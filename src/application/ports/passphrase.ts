/** Verifies a dashboard passphrase in constant time. Malformed hashes simply fail. */
export interface PassphraseVerifier {
  verify(passphrase: string, hash: string): Promise<boolean>;
}
