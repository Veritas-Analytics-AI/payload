import type { Payload } from 'payload'

import path from 'path'
import { commitTransaction, createLocalReq, initTransaction } from 'payload'
import { wait } from 'payload/shared'
import { fileURLToPath } from 'url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { devUser } from '../credentials.js'
import { initPayloadInt } from '../__helpers/shared/initPayloadInt.js'

let payload: Payload

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

describe('Login With Username Feature', () => {
  beforeAll(async () => {
    ;({ payload } = await initPayloadInt(dirname))
  })

  afterAll(async () => {
    await payload.destroy()
  })

  describe('a login with a username that is refused', () => {
    const collection = 'users'
    const createdUserIDs: (number | string)[] = []
    const refusal = {
      name: 'AuthenticationError',
      message: 'The username or password provided is incorrect.',
      status: 401,
    }

    const refuse = (username: string, password: string) =>
      payload
        .login({ collection, data: { password, username } })
        .catch(({ name, message, status }) => ({ name, message, status }))

    afterEach(async () => {
      for (const id of createdUserIDs) {
        await payload.delete({ id, collection })
      }
      createdUserIDs.length = 0
    })

    it('should refuse a user who does not exist, a wrong password and a locked user alike, in the words for a username', async () => {
      const existing = await payload.create({
        collection,
        data: { password: devUser.password, username: 'refused-existing' },
      })
      const locked = await payload.create({
        collection,
        data: { password: devUser.password, username: 'refused-locked' },
      })
      createdUserIDs.push(existing.id, locked.id)

      await payload.db.updateOne({
        id: locked.id,
        collection,
        data: { lockUntil: new Date(Date.now() + 600_000).toISOString() },
      })

      expect(await refuse('refused-nobody', devUser.password)).toStrictEqual(refusal)
      expect(await refuse('refused-existing', 'a-wrong-password')).toStrictEqual(refusal)
      expect(await refuse('refused-locked', 'a-wrong-password')).toStrictEqual(refusal)
      expect(await refuse('refused-locked', devUser.password)).toStrictEqual(refusal)
    })

    it('should refuse a user locked after their password was checked, in the same words', async () => {
      const user = await payload.create({
        collection,
        data: { password: devUser.password, username: 'refused-locked-later' },
      })
      createdUserIDs.push(user.id)
      // a lock that has written but not committed
      const lock = await createLocalReq({}, payload)
      await initTransaction(lock)
      await payload.db.updateOne({
        id: user.id,
        collection,
        data: { lockUntil: new Date(Date.now() + 600_000).toISOString() },
        req: lock,
      })

      const refused = refuse('refused-locked-later', devUser.password)
      // time to check the password before the lock commits
      await wait(100)
      await commitTransaction(lock)

      expect(await refused).toStrictEqual(refusal)
    })

    it('should refuse a user whose password changed after it was checked, in the same words', async () => {
      const user = await payload.create({
        collection,
        data: { password: devUser.password, username: 'refused-changed-later' },
      })
      createdUserIDs.push(user.id)
      // a password change that has written but not committed
      const change = await createLocalReq({}, payload)
      await initTransaction(change)
      await payload.update({
        id: user.id,
        collection,
        data: { password: 'changed123' },
        req: change,
      })

      const refused = refuse('refused-changed-later', devUser.password)
      // time to check the old password before the change commits
      await wait(100)
      await commitTransaction(change)

      expect(await refused).toStrictEqual(refusal)
    })
  })

  it('should not allow creation with neither email nor username', async () => {
    let errors = []
    try {
      await payload.create({
        collection: 'login-with-either',
        data: {
          email: null,
          username: null,
        },
      })
    } catch (error) {
      errors = error.data.errors
    }
    expect(errors).toHaveLength(2)
  })

  it('should not allow removing both username and email fields', async () => {
    const emailToUse = 'example@email.com'
    const usernameToUse = 'exampleUser'

    const exampleUser = await payload.create({
      collection: 'login-with-either',
      data: {
        email: emailToUse,
        username: usernameToUse,
        password: 'test',
      },
    })

    let errors = []
    try {
      await payload.update({
        collection: 'login-with-either',
        id: exampleUser.id,
        data: {
          email: null,
          username: null,
        },
      })
    } catch (error) {
      errors = error.data.errors
    }
    expect(errors).toHaveLength(2)

    errors = []
    await payload.update({
      collection: 'login-with-either',
      id: exampleUser.id,
      data: {
        username: null,
      },
    })
    expect(errors).toHaveLength(0)

    try {
      await payload.update({
        collection: 'login-with-either',
        id: exampleUser.id,
        data: {
          email: null,
        },
      })
    } catch (error) {
      errors = error.data.errors
    }
    expect(errors).toHaveLength(2)
  })

  it('should allow login with either username or email', async () => {
    await payload.create({
      collection: 'login-with-either',
      data: {
        email: devUser.email,
        username: 'dev',
        password: devUser.password,
      },
    })

    const loginWithEmail = await payload.login({
      collection: 'login-with-either',
      data: {
        email: devUser.email,
        password: devUser.password,
      },
    })
    expect(loginWithEmail).toHaveProperty('token')

    const loginWithUsername = await payload.login({
      collection: 'login-with-either',
      data: {
        username: 'dev',
        password: devUser.password,
      },
    })
    expect(loginWithUsername).toHaveProperty('token')
  })

  it('should allow mutliple creates with optional email and username', async () => {
    // create a user with just email
    await payload.create({
      collection: 'login-with-either',
      data: {
        email: 'email1@mail.com',
        password: 'test',
      },
    })

    // create second user with just email
    const emailUser2 = await payload.create({
      collection: 'login-with-either',
      data: {
        email: 'email2@mail.com',
        password: 'test',
      },
    })
    expect(emailUser2).toHaveProperty('id')

    // create user with just username
    await payload.create({
      collection: 'login-with-either',
      data: {
        username: 'username1',
        password: 'test',
      },
    })

    // create second user with just username
    const usernameUser2 = await payload.create({
      collection: 'login-with-either',
      data: {
        username: 'username2',
        password: 'test',
      },
    })
    expect(usernameUser2).toHaveProperty('id')
  })
})
