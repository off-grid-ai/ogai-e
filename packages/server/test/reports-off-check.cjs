// Every stand-in program starts with this: an engine we start with a usage report still on ends at once, and says which.
const SWITCHES = [
  'ORT_DISABLE_TELEMETRY',
  'ORT_RUNNING_UNIT_TESTS',
  'HF_HUB_DISABLE_TELEMETRY',
  'VLLM_NO_USAGE_STATS',
  'DO_NOT_TRACK'
];
const on = SWITCHES.filter(name => process.env[name] !== '1');
if (on.length) {
  console.error(`usage reports are on: ${on.join(', ')}`);
  process.exit(9);
}
