// Tells the build which update channel its phones read: the
// `expo-channel-name` request header the update endpoint
// (https://api.logjam.earth/ota/manifest) routes on.
//
// WHY A PLUGIN, NOT `updates.requestHeaders` IN app.config.ts. EAS Build sets
// the channel itself only when `updates.url` is on u.expo.dev
// (@expo/build-tools, utils/expoUpdates.js, isEASUpdateConfigured), so a
// self-hosted URL gets no header unless the project sets it. But the header
// must not be in the Expo config: the config is part of the native
// fingerprint, which is the runtime version, and a header that differs by build
// profile would give an `rc` build and the production build different
// runtimes, so an update checked on one would reach none of the other. A
// plugin runs at prebuild only, after the fingerprint, and its source is
// constant.
//
// `LOGJAM_UPDATE_CHANNEL` comes from the profile's `env` in eas.json. A build
// on EAS without it is refused: it would build, then ask the endpoint a
// question with no channel on every launch and never update. A local build
// (no `EAS_BUILD`) and the dev variant carry no channel and never update.
// Listed before `expo-updates` in app.json, so its mod runs after that one's,
// which removes a header the config does not declare. Guard:
// src/updateChannel.test.ts.
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const HEADERS_KEY =
  AndroidConfig.Updates.Config.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY;

module.exports = function withUpdateChannel(config) {
  if (process.env.LOGJAM_APP_VARIANT === "dev") return config;
  const channel = process.env.LOGJAM_UPDATE_CHANNEL;
  if (!channel) {
    if (process.env.EAS_BUILD)
      throw new Error(
        "LOGJAM_UPDATE_CHANNEL is not set: add it to this build profile's env in eas.json, or the build never receives an update.",
      );
    return config;
  }
  // Android only: Logjam GPS is not released on iOS.
  return withAndroidManifest(config, (cfg) => {
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults),
      HEADERS_KEY,
      JSON.stringify({ "expo-channel-name": channel }),
    );
    return cfg;
  });
};
