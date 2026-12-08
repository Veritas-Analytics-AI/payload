import type { Where } from '../../types/index.js'
import type { PreferenceUpdateRequest } from '../types.js'

import { APIError } from '../../errors/APIError.js'
import { UnauthorizedError } from '../../errors/UnauthorizedError.js'
import { commitTransaction } from '../../utilities/commitTransaction.js'
import { initTransaction } from '../../utilities/initTransaction.js'
import { killTransaction } from '../../utilities/killTransaction.js'
import {
  getPreferenceValueBytes,
  MAX_PREFERENCE_BYTES_PER_USER,
  MAX_PREFERENCE_KEY_LENGTH,
  MAX_PREFERENCE_VALUE_BYTES,
  MAX_PREFERENCES_PER_USER,
  preferencesCollectionSlug,
} from '../config.js'

export async function update(args: PreferenceUpdateRequest) {
  const {
    key,
    req: { payload },
    req,
    user,
    value,
  } = args

  if (!user) {
    throw new UnauthorizedError(req.t)
  }

  // The upsert below skips the collection's field validation, so its bounds are checked here
  if (typeof key !== 'string' || !key || key.length > MAX_PREFERENCE_KEY_LENGTH) {
    throw new APIError('Invalid preference key.', 400)
  }

  const valueBytes = getPreferenceValueBytes(value)

  if (valueBytes > MAX_PREFERENCE_VALUE_BYTES) {
    throw new APIError('Preference value too large.', 413)
  }

  const owner: Where[] = [
    { 'user.value': { equals: user.id } },
    { 'user.relationTo': { equals: user.collection } },
  ]

  const where: Where = {
    and: [{ key: { equals: key } }, ...owner],
  }

  const shouldCommit = await initTransaction(req)

  try {
    // The user's writes take turns, so that those sent together count what each other stores
    await payload.db.findOne({
      collection: user.collection,
      lock: true,
      req,
      select: {},
      where: { id: { equals: user.id } },
    })

    const { docs: preferences } = await payload.db.find<{
      id: number | string
      key?: string
      value?: unknown
    }>({
      collection: preferencesCollectionSlug,
      limit: 0,
      pagination: false,
      req,
      select: { key: true, value: true },
      sort: '-createdAt',
      where: { and: owner },
    })
    // Where earlier writes left a key several times, the one created last: the admin reads that one
    const replaced = preferences.find((preference) => preference.key === key)
    const otherPreferences = preferences.filter((preference) => preference !== replaced)

    if (!replaced && preferences.length >= MAX_PREFERENCES_PER_USER) {
      throw new APIError('Too many preferences.', 429)
    }

    const otherBytes = otherPreferences.reduce(
      (bytes, preference) => bytes + getPreferenceValueBytes(preference.value),
      0,
    )

    if (otherBytes + valueBytes > MAX_PREFERENCE_BYTES_PER_USER) {
      throw new APIError('Preferences too large.', 413)
    }

    const preference = {
      key,
      user: {
        relationTo: user.collection,
        value: user.id,
      },
      value,
    }

    const doc = await payload.db.upsert({
      collection: preferencesCollectionSlug,
      data: preference,
      req,
      where: replaced ? { id: { equals: replaced.id } } : where,
    })

    if (shouldCommit) {
      await commitTransaction(req)
    }

    return doc
  } catch (error: unknown) {
    await killTransaction(req)
    throw error
  }
}
