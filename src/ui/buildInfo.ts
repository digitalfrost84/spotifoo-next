declare const __APP_VERSION__: string | undefined;
declare const __APP_COMMIT__: string | undefined;
declare const __APP_BUILD_TIME__: string | undefined;

export interface AppBuildInfo {
  readonly version: string;
  readonly commit: string;
  readonly builtAt: string;
  readonly label: string;
}

const version = typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : 'dev';
const commit = typeof __APP_COMMIT__ === 'string' && __APP_COMMIT__ ? __APP_COMMIT__ : 'dev';
const builtAt = typeof __APP_BUILD_TIME__ === 'string' ? __APP_BUILD_TIME__ : '';

const label =
  commit !== 'dev' && !version.includes(commit) ? `${version} · ${commit}` : version;

export const APP_BUILD_INFO: AppBuildInfo = {
  version,
  commit,
  builtAt,
  label,
};
