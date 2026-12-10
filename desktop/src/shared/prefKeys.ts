// One-time rename of build-version preference keys (e.g. "detectionEngine54") to plain
// names. The Android TV app applies the identical mapping (PrefsMigration.java).
export const RENAMED_ALERT_KEYS: Record<string, string> = {
  localDetectionEnabled51: 'localDetectionEnabled',
  localQuietStart51: 'localQuietStart',
  localQuietEnd51: 'localQuietEnd',
  localQuiet51: 'localQuietEnabled',
  detectionEngine54: 'detectionEngine',
  localPreview51: 'localPreview',
  localDetectionMode50: 'localDetectionMode',
  aiQuality52: 'aiQuality',
  aiNight53: 'aiNight',
  aiZone52: 'aiZone',
  aiConfirmMode53: 'aiConfirmMode',
  aiFraming53: 'aiFraming'
}
export const RENAMED_SECURITY_KEYS: Record<string, string> = { dvrRetention44: 'dvrRetentionMinutes' }
/** Per-camera remembered quality: "singleHD43:<camera key>" becomes "singleHD:<camera key>". */
export const RENAMED_PREFIXES: Record<string, string> = { 'singleHD43:': 'singleHD:' }
