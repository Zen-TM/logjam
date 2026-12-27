// Rules 2 and 3 of docs/decisions/0023-ota-runtime-is-the-native-fingerprint.md,
// as far as a job with no Expo token can check them. `ota-publish.js promote
// --to production` refuses unless this passes. The runtime is not compared
// with the store builds': ota-plan.yml (ota-hotfix.js) refuses a hotfix that
// moves the release's fingerprint instead, and by hand the runbook checks it
// with `eas build:list`. Guard: src/productionUpdate.test.ts.

function branchRefusal(branch, version) {
  if (branch === `release/mobile-v${version}`) return null;
  return `A production update is promoted only from release/mobile-v${version}, cut from the tag of the build it fixes; this checkout is on ${branch}.`;
}

function checkoutRefusal(fromTag, version) {
  if (fromTag) return null;
  return `This checkout does not descend from tag mobile-v${version} (run git fetch --tags if the tag exists).`;
}

const productionRefusal = ({ branch, fromTag }, version) =>
  branchRefusal(branch, version) ?? checkoutRefusal(fromTag, version);

module.exports = { branchRefusal, checkoutRefusal, productionRefusal };
