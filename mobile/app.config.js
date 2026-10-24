// Extends app.json. Local (Gradle / `expo run`) builds have no EAS Build profile to set the
// update channel, so it comes from the profile named by CODAQ_PROFILE (default "lab", the stage
// local test builds point at). EAS builds set the channel from eas.json and ignore this header.
// Publishing: scripts/publish-update.mjs.
const { build } = require("./eas.json");

module.exports = ({ config }) => {
  const profile = process.env.CODAQ_PROFILE || "lab";
  const channel = build[profile]?.channel;
  if (!channel) throw new Error(`CODAQ_PROFILE=${profile} has no channel in eas.json`);
  return {
    ...config,
    updates: { ...config.updates, requestHeaders: { "expo-channel-name": channel } },
  };
};
