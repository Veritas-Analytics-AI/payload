import { describe, expect, it, vi } from 'vitest'

import type { PayloadRequest } from '../../types/index.js'

import {
  MAX_PREFERENCE_BYTES_PER_USER,
  MAX_PREFERENCE_KEY_LENGTH,
  MAX_PREFERENCE_VALUE_BYTES,
  MAX_PREFERENCES_PER_USER,
} from '../config.js'
import { update } from './update.js'

// A value whose JSON, a quoted string, takes `bytes`
const valueOfBytes = (bytes: number) => 'x'.repeat(bytes - 2)

// The preferences that the user holds before the write
const withPreferences = (preferences: { id?: number; key: string; value: unknown }[]) => {
  const find = vi.fn(() => ({ docs: preferences }))
  const findOne = vi.fn()
  const upsert = vi.fn(({ data }) => data)
  const req = {
    payload: { db: { find, findOne, upsert } },
    t: (key: string) => key,
  } as unknown as PayloadRequest

  return {
    find,
    req,
    upsert,
    user: { id: 1, collection: 'users' } as unknown as PayloadRequest['user'],
  }
}

// Values that leave `bytesLeft` of the most a user holds: one small, the others of the largest size
const smallValueBytes = 100
const bytesLeft = MAX_PREFERENCE_VALUE_BYTES - smallValueBytes
const nearlyFull = [
  { key: 'small', value: valueOfBytes(smallValueBytes) },
  ...Array.from(
    { length: MAX_PREFERENCE_BYTES_PER_USER / MAX_PREFERENCE_VALUE_BYTES - 1 },
    (_, index) => ({ key: `key-${index}`, value: valueOfBytes(MAX_PREFERENCE_VALUE_BYTES) }),
  ),
]

describe('update preference', () => {
  it('should refuse a value over the size limit, and write nothing', async () => {
    const { req, upsert, user } = withPreferences([])

    await expect(
      update({ key: 'nav', req, user, value: 'x'.repeat(MAX_PREFERENCE_VALUE_BYTES) }),
    ).rejects.toMatchObject({ status: 413 })
    expect(upsert).not.toHaveBeenCalled()
  })

  it('should refuse a key that is not a short string', async () => {
    const { req, user } = withPreferences([])

    for (const key of ['', 'k'.repeat(MAX_PREFERENCE_KEY_LENGTH + 1), undefined]) {
      await expect(update({ key: key as string, req, user, value: 1 })).rejects.toMatchObject({
        status: 400,
      })
    }
  })

  it('should refuse a new key once the user holds the most preferences, but update an existing one', async () => {
    const preferences = Array.from({ length: MAX_PREFERENCES_PER_USER }, (_, index) => ({
      key: `key-${index}`,
      value: 1,
    }))
    const full = withPreferences(preferences)

    await expect(
      update({ key: 'new', req: full.req, user: full.user, value: 1 }),
    ).rejects.toMatchObject({ status: 429 })
    expect(full.upsert).not.toHaveBeenCalled()

    const existing = withPreferences(preferences)

    await update({ key: 'key-0', req: existing.req, user: existing.user, value: 1 })
    expect(existing.upsert).toHaveBeenCalledOnce()
  })

  it("should refuse a value that takes the user's values over the most they hold together, and write nothing", async () => {
    const { req, upsert, user } = withPreferences(nearlyFull)

    await expect(
      update({ key: 'new', req, user, value: valueOfBytes(bytesLeft + 1) }),
    ).rejects.toMatchObject({ status: 413 })
    expect(upsert).not.toHaveBeenCalled()
  })

  it("should write a value that takes the user's values to the most they hold together, counting the value that its key held as replaced", async () => {
    const added = withPreferences(nearlyFull)

    await update({ key: 'new', req: added.req, user: added.user, value: valueOfBytes(bytesLeft) })
    expect(added.upsert).toHaveBeenCalledOnce()

    const replaced = withPreferences(nearlyFull)

    await update({
      key: 'small',
      req: replaced.req,
      user: replaced.user,
      value: valueOfBytes(MAX_PREFERENCE_VALUE_BYTES),
    })
    expect(replaced.upsert).toHaveBeenCalledOnce()
  })

  it('should replace the row created last where earlier writes left a key several times', async () => {
    const { find, req, upsert, user } = withPreferences([
      { id: 2, key: 'nav', value: 'created last' },
      { id: 1, key: 'nav', value: 'created first' },
    ])

    await update({ key: 'nav', req, user, value: 'new' })

    expect(find).toHaveBeenCalledWith(expect.objectContaining({ sort: '-createdAt' }))
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { equals: 2 } } }))
  })
})
