import type { SanitizedCollectionConfig } from '../../../collections/config/types.js'

import { type JsonObject, type Payload, type TypedUser } from '../../../index.js'
import { isUserLocked } from '../../isUserLocked.js'
import { updateSessions } from '../../sessions.js'

type Args = {
  collection: SanitizedCollectionConfig
  payload: Payload
  user: TypedUser
}

// Note: this function does not use req in its updates, as we want those to be visible in parallel requests that are on a different
// transaction. At the same time, we want updates from parallel requests to be visible here.
export const incrementLoginAttempts = async ({
  collection,
  payload,
  user,
}: Args): Promise<void> => {
  const {
    auth: { lockTime, maxLoginAttempts },
  } = collection

  const currentTime = Date.now()

  let updatedLockUntil: null | string = null
  let updatedLoginAttempts: null | number = null

  const hasExpiredLock = Boolean(user.lockUntil && !isUserLocked(new Date(user.lockUntil)))

  // Expired lock, restart count at 1. Only the first of the attempts that read this lock restarts
  // it: the others find it gone, and are counted on top of that 1 below.
  const restartedUser = hasExpiredLock
    ? await payload.db.updateOne({
        collection: collection.slug,
        data: {
          lockUntil: null,
          loginAttempts: 1,
        },
        select: {
          lockUntil: true,
          loginAttempts: true,
        },
        where: {
          id: { equals: user.id },
          lockUntil: { equals: user.lockUntil },
        },
      })
    : null

  if (restartedUser) {
    updatedLockUntil = restartedUser.lockUntil
    updatedLoginAttempts = restartedUser.loginAttempts
    user.lockUntil = updatedLockUntil
  } else {
    const data: JsonObject = {
      loginAttempts: {
        $inc: 1,
      },
    }

    // The attempts read with an expired lock are those before the restart: the checks of the
    // stored count below lock the account
    const willReachMaxAttempts =
      !hasExpiredLock &&
      typeof user.loginAttempts === 'number' &&
      user.loginAttempts + 1 >= maxLoginAttempts
    // Lock the account if at max attempts and not already locked
    if (willReachMaxAttempts) {
      const lockUntil = new Date(currentTime + lockTime).toISOString()
      data.lockUntil = lockUntil
    }

    const updatedUser = await payload.db.updateOne({
      id: user.id,
      collection: collection.slug,
      data,
      select: {
        lockUntil: true,
        loginAttempts: true,
      },
    })

    updatedLockUntil = updatedUser.lockUntil
    updatedLoginAttempts = updatedUser.loginAttempts
  }

  if (updatedLoginAttempts === null) {
    throw new Error('Failed to update login attempts or lockUntil for user')
  }

  // Check updated latest lockUntil and loginAttempts in case there were parallel updates
  const reachedMaxAttemptsForCurrentUser =
    typeof updatedLoginAttempts === 'number' && updatedLoginAttempts - 1 >= maxLoginAttempts

  const reachedMaxAttemptsForNextUser =
    typeof updatedLoginAttempts === 'number' && updatedLoginAttempts >= maxLoginAttempts

  if (reachedMaxAttemptsForCurrentUser) {
    user.lockUntil = updatedLockUntil
  }
  user.loginAttempts = updatedLoginAttempts - 1 // -1, as the updated increment is applied for the *next* login attempt, not the current one

  if (
    reachedMaxAttemptsForNextUser &&
    (!updatedLockUntil || !isUserLocked(new Date(updatedLockUntil)))
  ) {
    // If lockUntil reached max login attempts due to multiple parallel attempts but user was not locked yet,
    const newLockUntil = new Date(currentTime + lockTime).toISOString()

    await payload.db.updateOne({
      id: user.id,
      collection: collection.slug,
      data: {
        lockUntil: newLockUntil,
      },
      returning: false,
    })

    if (reachedMaxAttemptsForCurrentUser) {
      user.lockUntil = newLockUntil
    }

    if (collection.auth.useSessions) {
      // Remove all active sessions that have been created in a 20 second window. This protects
      // against brute force attacks - example: 99 incorrect, 1 correct parallel login attempts.
      // The correct login attempt will be finished first, as it's faster due to not having to perform
      // an additional db update here.
      // However, this request (the incorrect login attempt request) can kill the successful login attempt here.

      // A transaction of its own, as the updates above don't use the caller's
      user.sessions = await updateSessions({
        collectionConfig: collection,
        payload,
        req: { payload },
        update: (sessions) =>
          sessions.filter((session) => {
            const sessionCreatedAt = new Date(session.createdAt)
            const twentySecondsAgo = new Date(currentTime - 20000)

            // Remove sessions created within the last 20 seconds
            return sessionCreatedAt <= twentySecondsAgo
          }),
        userID: user.id,
      })
    }
  }
}
