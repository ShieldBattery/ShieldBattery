import {
  launch,
  LaunchArgs,
  StimpackProcess,
  terminate,
  waitForExit,
} from '@shieldbattery/stimpack'

class Process {
  constructor(private nativeProcess: StimpackProcess) {}

  async waitForExit(): Promise<number> {
    return waitForExit(this.nativeProcess)
  }

  /**
   * Forcibly ends the process, which then exits with code 1. Does nothing if it has already
   * exited. Only starts the termination; {@link waitForExit} still reports when it is gone.
   */
  terminate(): void {
    terminate(this.nativeProcess)
  }
}

export async function launchProcess(args: LaunchArgs) {
  // Uses dynamic import to avoid ever pulling this into the Web build
  const process = await launch(args)
  return new Process(process)
}
