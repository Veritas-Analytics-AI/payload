// @ts-strict-ignore
import crypto from 'crypto'

import type { TypeWithID } from '../../../collections/config/types.js'
import type { SanitizedConfig } from '../../../config/types.js'

import { InvalidConfiguration } from '../../../errors/index.js'
import {
  getPasswordHashParameters,
  isCurrentPasswordHash,
  isUnsupportedIterationsError,
  passwordHashKeyLength,
  pbkdf2Promisified,
} from './generatePasswordSaltHash.js'

// What a password is hashed with when there is no stored hash to check it against
const absentPasswordSalt = '0'.repeat(64)

type Doc = Record<string, unknown> & TypeWithID

type AuthenticationResult = {
  doc: Doc
  shouldUpdatePasswordHash: boolean
}

type Args = {
  /** The user whose stored hash the password is checked against, or `null` when there is none */
  doc: Doc | null
  password: string
  passwordHashIterations: SanitizedConfig['auth']['passwordHashIterations']
}

/**
 * Checks the password against the hash that `doc` stores. Without a `doc`, or with one that stores
 * no password, it still hashes the password once, as for a password set today, so that a caller
 * can't tell from the time it takes whether there was a password to check.
 */
export const authenticateLocalStrategy = async ({
  doc,
  password,
  passwordHashIterations,
}: Args): Promise<AuthenticationResult | null> => {
  try {
    const hash = doc?.hash
    const salt = doc?.salt

    if (doc && typeof salt === 'string' && typeof hash === 'string') {
      const { hash: storedHash, iterations, keyLength } = getPasswordHashParameters(hash)
      const hashBuffer = await pbkdf2Promisified({ iterations, keyLength, password, salt })
      const storedHashBuffer = Buffer.from(storedHash, 'hex')

      if (
        hashBuffer.length === storedHashBuffer.length &&
        crypto.timingSafeEqual(hashBuffer, storedHashBuffer)
      ) {
        return {
          doc,
          shouldUpdatePasswordHash: !isCurrentPasswordHash({ hash, passwordHashIterations }),
        }
      }
    } else {
      await pbkdf2Promisified({
        iterations: passwordHashIterations,
        keyLength: passwordHashKeyLength,
        password,
        salt: absentPasswordSalt,
      })
    }

    return null
  } catch (err) {
    // Without this error, the failed login would count against the user's login attempts
    if (isUnsupportedIterationsError(err)) {
      throw new InvalidConfiguration(
        "This environment does not support the PBKDF2 iterations of this user's stored password hash. The user must reset their password.",
      )
    }

    return null
  }
}
