// Vite injects this into each client. Never substitute network or storage data.
declare const __IPOINT_BUILD__: Readonly<{
  version: string;
  buildId: string;
}>;

export const loadedBuild = __IPOINT_BUILD__;
