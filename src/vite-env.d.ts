/// <reference types="vite/client" />

declare module '*.glb?url' {
  const src: string;
  export default src;
}

interface ImportMetaEnv {
  /** `1` builds the device log into a production bundle, for phone testing. */
  readonly VITE_DEVICE_LOG?: string;
}
