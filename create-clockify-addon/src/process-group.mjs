/**
 * Send a signal to the process group of a child that was started with `detached`. It returns false when the group has
 * ended. A child can end before Node notices it. In that time macOS answers EPERM and Linux takes the signal. The group is
 * our own, so EPERM does not mean a missing right here.
 */
export function signalGroup(child, signal, kill = process.kill) {
  try {
    kill(-child.pid, signal);
    return true;
  } catch (error) {
    if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
    return false;
  }
}
