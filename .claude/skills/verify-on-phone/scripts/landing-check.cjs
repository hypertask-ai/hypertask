const SIGN_IN_PATH = /(?:^|\/)(?:login|signin|sign-in)(?:\/|$)/i;

function pathname(value) {
  return new URL(value, "http://localhost").pathname;
}

function isSignInPath(value) {
  return SIGN_IN_PATH.test(pathname(value));
}

function isStaleSignInLanding(requested, landed) {
  return isSignInPath(landed) && !isSignInPath(requested);
}

module.exports = { isSignInPath, isStaleSignInLanding };
