/** A static file with every encoding prepared ahead of time. */
export interface WebAsset {
  /** Content-hashed file name, so it can be cached forever. */
  readonly name: string;
  readonly type: string;
  readonly identity: Uint8Array<ArrayBuffer>;
  readonly gzip: Uint8Array<ArrayBuffer>;
  readonly br: Uint8Array<ArrayBuffer>;
}

/** The compiled dashboard front end. */
export interface WebAssets {
  readonly script: WebAsset;
  readonly style: WebAsset;
}
