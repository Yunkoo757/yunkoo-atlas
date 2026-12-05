/** Decryption is shared within the main process and only for the currently saved ciphertext. */
export function createCredentialSession(decrypt: (ciphertext: string) => Promise<string>) {
  let entry: { ciphertext: string; result: Promise<string> } | undefined

  return {
    read(ciphertext: string) {
      if (entry?.ciphertext === ciphertext) return entry.result
      const result = decrypt(ciphertext)
      entry = { ciphertext, result }
      void result.catch(() => {
        if (entry?.result === result) entry = undefined
      })
      return result
    },
    retain(ciphertext: string | undefined) {
      if (entry?.ciphertext !== ciphertext) entry = undefined
    },
  }
}
