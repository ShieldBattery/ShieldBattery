/** Navigates the browser to download the latest ShieldBattery installer. */
export function navigateToDownload() {
  window.location.assign(`/published_artifacts/win/ShieldBattery.latest.exe?t${Date.now()}`)
}
