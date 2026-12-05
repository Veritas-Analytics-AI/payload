import type { CollectionConfig } from '../collections/config/types.js'
import type { Access, Config } from '../config/types.js'
import type { Where } from '../types/index.js'

import { deleteHandler } from './requestHandlers/delete.js'
import { findByIDHandler } from './requestHandlers/findOne.js'
import { updateHandler } from './requestHandlers/update.js'

export const MAX_PREFERENCE_KEY_LENGTH = 256

export const MAX_PREFERENCE_VALUE_BYTES = 256 * 1024

export const MAX_PREFERENCES_PER_USER = 5000

/**
 * The most that the values of a user's preferences take together. The admin's largest values are
 * a document's collapsed rows, about 60 bytes for each array or blocks row: with every row
 * collapsed, seven study documents of 328 to 1,355 rows took 15 KB to 83 KB each and 301 KB
 * together, and the columns, sort and limit of a list about 1 KB. This is 13 times that.
 */
export const MAX_PREFERENCE_BYTES_PER_USER = 4 * 1024 * 1024

export const getPreferenceValueBytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value ?? null))

const preferenceAccess: Access = ({ req }) => {
  if (!req.user) {
    return false
  }

  const userValueCondition: Where = {
    'user.value': {
      equals: req.user.id,
    },
  }

  const userRelationCondition: Where = {
    'user.relationTo': {
      equals: req.user.collection,
    },
  }

  return {
    and: [userValueCondition, userRelationCondition],
  }
}

export const preferencesCollectionSlug = 'payload-preferences'

export const getPreferencesCollection = (config: Config): CollectionConfig => ({
  slug: preferencesCollectionSlug,
  access: {
    // A preference is written by the update operation only, which bounds what a user holds: the
    // /:key endpoint and the admin's server call it
    create: () => false,
    delete: preferenceAccess,
    read: preferenceAccess,
    update: () => false,
  },
  admin: {
    hidden: true,
  },
  endpoints: [
    {
      handler: findByIDHandler,
      method: 'get',
      path: '/:key',
    },
    {
      handler: deleteHandler,
      method: 'delete',
      path: '/:key',
    },
    {
      handler: updateHandler,
      method: 'post',
      path: '/:key',
    },
  ],
  fields: [
    {
      name: 'user',
      type: 'relationship',
      hooks: {
        beforeValidate: [
          ({ req }) => {
            if (!req?.user) {
              return null
            }

            return {
              relationTo: req?.user.collection,
              value: req?.user.id,
            }
          },
        ],
      },
      index: true,
      relationTo: config
        .collections!.filter((collectionConfig) => collectionConfig.auth)
        .map((collectionConfig) => collectionConfig.slug),
      required: true,
    },
    {
      name: 'key',
      type: 'text',
      index: true,
      maxLength: MAX_PREFERENCE_KEY_LENGTH,
    },
    {
      name: 'value',
      type: 'json',
      validate: (value) => {
        if (value) {
          try {
            if (getPreferenceValueBytes(value) > MAX_PREFERENCE_VALUE_BYTES) {
              return 'Preference value too large'
            }
          } catch {
            return 'Invalid JSON'
          }
        }

        return true
      },
    },
  ],
  lockDocuments: false,
})
