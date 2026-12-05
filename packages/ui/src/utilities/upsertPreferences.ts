import type { DefaultDocumentIDType, Payload, PayloadRequest } from 'payload'

import { dequal } from 'dequal/lite'
import { APIError, isolateObjectProperty, updatePreference } from 'payload'
import { cache } from 'react'

import { removeUndefined } from './removeUndefined.js'

type PreferenceDoc<T> = {
  id: DefaultDocumentIDType | undefined
  value?: T | undefined
}

type DefaultMerge = <T>(existingValue: T, incomingValue: T | undefined) => T

const defaultMerge: DefaultMerge = <T>(existingValue: T, incomingValue: T | undefined) =>
  ({
    ...(typeof existingValue === 'object' ? existingValue : {}), // Shallow merge existing prefs to acquire any missing keys from incoming value
    ...removeUndefined(incomingValue || {}),
  }) as T

export const getPreferences = cache(
  async <T>(
    key: string,
    payload: Payload,
    userID: DefaultDocumentIDType,
    userSlug: string,
  ): Promise<PreferenceDoc<T>> => {
    const result = (await payload
      .find({
        collection: 'payload-preferences',
        depth: 0,
        limit: 1,
        pagination: false,
        where: {
          and: [
            {
              key: {
                equals: key,
              },
            },
            {
              'user.relationTo': {
                equals: userSlug,
              },
            },
            {
              'user.value': {
                equals: userID,
              },
            },
          ],
        },
      })
      .then((res) => res.docs?.[0])) as { id: DefaultDocumentIDType; value: T }

    return result
  },
)

/**
 * Will update the given preferences by key, creating a new record if it doesn't already exist, or merging existing preferences with the new value.
 * This is not possible to do with the existing `db.upsert` operation because it stores on the `value` key and does not perform a deep merge beyond the first level.
 * I.e. if you have a preferences record with a `value` key, `db.upsert` will overwrite the existing value. In the future if this supported we should use that instead.
 * A value that would take what the user holds over a limit is returned and not stored: the view that
 * asked for it renders with it, and it isn't remembered.
 * @param req - The PayloadRequest object
 * @param key - The key of the preferences to update
 * @param value - The new value to merge with the existing preferences
 */
export const upsertPreferences = async <T extends Record<string, unknown> | string>({
  customMerge,
  key,
  req,
  value: incomingValue,
}: {
  customMerge?: (existingValue: T, incomingValue: T, defaultMerge: DefaultMerge) => T
  key: string
  req: PayloadRequest
  value: T
}): Promise<T> => {
  const existingPrefs: PreferenceDoc<T> = req.user
    ? await getPreferences<T>(key, req.payload, req.user.id, req.user.collection)
    : ({} as PreferenceDoc<T>)

  const storeWithinLimits = async (value: T): Promise<T> => {
    try {
      const preference = await updatePreference({
        key,
        // The write's own transaction, apart from what else reads through this request
        req: isolateObjectProperty(req, 'transactionID'),
        user: req.user,
        value,
      })

      return preference.value
    } catch (error) {
      // What the write answers for a value that is too large, or that takes the user over the
      // most keys or the most bytes they hold
      if (error instanceof APIError && (error.status === 413 || error.status === 429)) {
        return value
      }

      throw error
    }
  }

  let newPrefs = existingPrefs?.value

  if (!existingPrefs?.id) {
    return storeWithinLimits(incomingValue)
  } else {
    let mergedPrefs: T

    if (typeof customMerge === 'function') {
      mergedPrefs = customMerge(existingPrefs.value, incomingValue, defaultMerge)
    } else {
      // Strings are valid JSON, i.e. `locale` saved as a string to the locale preferences
      mergedPrefs =
        typeof incomingValue === 'object'
          ? defaultMerge<T>(existingPrefs.value, incomingValue)
          : incomingValue
    }

    if (!dequal(mergedPrefs, existingPrefs.value)) {
      newPrefs = await storeWithinLimits(mergedPrefs)
    }
  }

  return newPrefs
}
