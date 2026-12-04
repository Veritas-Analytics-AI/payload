import type { SanitizedCollectionConfig } from '../../collections/config/types.js'
import type { FlattenedField } from '../../fields/config/types.js'
import type { SanitizedGlobalConfig } from '../../globals/config/types.js'
import type { PayloadRequest, Sort, Where } from '../../types/index.js'
import type { EntityPolicies } from './types.js'

import { QueryError } from '../../errors/QueryError.js'
import { getLocalizedPaths } from '../getLocalizedPaths.js'
import { validateQueryPaths } from './validateQueryPaths.js'

type Args = {
  overrideAccess: boolean
  req: PayloadRequest
  sort?: Sort
  versionFields?: FlattenedField[]
} & (
  | {
      collectionConfig: SanitizedCollectionConfig
      globalConfig?: undefined
    }
  | {
      collectionConfig?: undefined
      globalConfig: SanitizedGlobalConfig
    }
)

/**
 * Ensures sort paths are subject to the same field-read access checks as query `where` paths,
 * since database sorting happens before response-time field redaction.
 */
export const validateSortQuery = async ({
  collectionConfig,
  globalConfig,
  overrideAccess,
  req,
  sort,
  versionFields,
}: Args): Promise<void> => {
  if (overrideAccess || !sort) {
    return
  }

  const fields = versionFields || (globalConfig || collectionConfig).flattenedFields
  const sortFields = Array.isArray(sort) ? sort : [sort]
  const where: Where = {}
  // The database sorts by a related document's field whether or not the user can read that document,
  // so a sort through a collection the user can read only part of ranks by documents they can't read.
  const relatedSorts: { collectionSlug: string; path: string }[] = []

  for (const sortField of sortFields) {
    const path = sortField.replace(/^-/, '').replace(/__/g, '.')
    // Hidden fields must resolve here, including across relationships, so that
    // validateQueryPaths can reject them instead of the sort path being skipped.
    const paths = getLocalizedPaths({
      collectionSlug: collectionConfig?.slug,
      fields,
      globalSlug: globalConfig?.slug,
      incomingPath: path,
      locale: req.locale!,
      payload: req.payload,
      showHiddenFields: true,
    })

    if (path !== 'id' && path !== '_id' && paths.every(({ invalid }) => !invalid)) {
      where[path] = { exists: true }

      for (const [i, { collectionSlug, path: segment }] of paths.entries()) {
        const traversedField = paths[i - 1]?.field
        const isRelatedDocumentField =
          traversedField?.type === 'join' ||
          // a relationship's own column holds the related document's ID
          ((traversedField?.type === 'relationship' || traversedField?.type === 'upload') &&
            segment !== 'id')

        if (collectionSlug && isRelatedDocumentField) {
          relatedSorts.push({ collectionSlug, path })
        }
      }
    }
  }

  if (Object.keys(where).length === 0) {
    return
  }

  // validateQueryPaths fills it with the permissions of each collection that a path goes through
  const policies: EntityPolicies = { collections: {}, globals: {} }

  if (collectionConfig) {
    await validateQueryPaths({
      collectionConfig,
      overrideAccess,
      policies,
      req,
      versionFields,
      where,
    })
  } else {
    await validateQueryPaths({
      globalConfig,
      overrideAccess,
      policies,
      req,
      versionFields,
      where,
    })
  }

  const refusedSorts = relatedSorts.filter(
    ({ collectionSlug }) => policies.collections![collectionSlug]?.read?.where,
  )

  if (refusedSorts.length) {
    throw new QueryError(refusedSorts.map(({ path }) => ({ path })))
  }
}
