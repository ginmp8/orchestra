// #901 (spec #890, ADR 0016) — the fleet and system nouns of the generated CLI grammar: run, gate, bus, resources, insights, sandbox, app, log.
// One entry per host method; #904's CLI_REGISTRY spreads this list and its PENDING_METHODS no longer names these methods. A write (`writes: true`) is journaled by the /call route.
import type { CliRegistryEntry } from './cli-registry.ts';

type Arg = CliRegistryEntry['args'][number];
const pos = (name: string, type: Arg['type'] = 'string', required = true): Arg => ({ name, type, required, positional: true });
const flag = (name: string, type: Arg['type'] = 'string', required = false): Arg => ({ name, type, required, positional: false });

const read = (noun: string, verb: string, method: string, help: string, args: Arg[] = []): CliRegistryEntry => ({ noun, verb, method, args, writes: false, secret: false, targetRequired: false, help });
const write = (noun: string, verb: string, method: string, help: string, args: Arg[] = []): CliRegistryEntry => ({ noun, verb, method, args, writes: true, secret: false, targetRequired: false, help });

export const FLEET_REGISTRY_ENTRIES: CliRegistryEntry[] = [
  // run — the fleet Pause (the window's Pause / Reprise buttons, run as the human)
  write('run', 'pause', 'pausePause', 'Pause the run of an orchestrator workspace: soft (douce) or hard (dure)', [pos('wsId'), pos('mode')]),
  write('run', 'resume', 'pauseResume', 'Start the structured Reprise of a paused run', [pos('wsId')]),
  write('run', 'release', 'pauseRelease', 'Release members during a Reprise: workspace ids, or `all` (the run of <wsId>)', [pos('wsId'), pos('targets', 'string[]'), flag('carrierRunId')]),
  read('run', 'overview', 'pauseOverview', 'The pause state of the whole fleet: carriers, rosters, Bilan, per-workspace badges'),
  // gate — the human decision gates (the window's Asks)
  read('gate', 'list', 'busHumanGates', 'Every open human-directed gate, oldest first'),
  write('gate', 'resolve', 'resolveHumanGate', "Record the human's ruling on an open gate and re-wake its asker", [pos('gateId', 'number'), pos('resolution')]),
  // bus — the fleet bus
  read('bus', 'snapshot', 'busSnapshot', 'The bus pane projection for one run (the whole bus when no run is given)', [pos('runId', 'string', false)]),
  read('bus', 'runs', 'busListRuns', 'The mission -> wave tree, each run with its frozen switches'),
  read('bus', 'switches', 'busSwitches', 'The live bus switch values'),
  write('bus', 'set-switches', 'setBusSwitches', 'Flip live bus switches (JSON object of switch -> boolean); runs already in flight keep theirs', [pos('switches', 'json')]),
  read('bus', 'cap', 'busCapSummary', 'The memory-cap activation: live default, open runs that froze it ON, host support'),
  read('bus', 'divergence', 'getBusDivergence', 'Where the bus and the store disagree'),
  // resources
  read('resources', 'sample', 'sampleResources', 'One live sample of CPU / memory / disk and the process trees'),
  read('resources', 'memory', 'memoryBanner', 'The memory banner state (memory guard)'),
  read('resources', 'watchers', 'watchersStatus', 'Every armed directory watcher and its health'),
  // insights — the self-tune pipeline
  read('insights', 'runs', 'listSelfTuneRuns', 'The self-tune runs'),
  write('insights', 'start', 'startSelfTune', 'Start a self-tune run'),
  read('insights', 'output', 'getSelfTuneOutput', 'The output of a self-tune run', [pos('runId')]),
  read('insights', 'reports', 'listSelfTuneReports', 'The self-tune reports'),
  read('insights', 'lessons', 'readSelfTuneLessons', 'The lessons file the self-tune pipeline maintains'),
  // sandbox
  write('sandbox', 'import', 'importToSandbox', 'Import a workspace into a sandbox endpoint', [pos('id'), pos('endpoint')]),
  write('sandbox', 'eject', 'ejectFromSandbox', 'Eject a workspace from its sandbox', [pos('id')]),
  write('sandbox', 'backup', 'backupSandbox', 'Back up a sandbox workspace; prints the backup path', [pos('id')]),
  read('sandbox', 'control', 'sandboxControlState', 'Which machine holds control of a sandbox workspace', [pos('id')]),
  write('sandbox', 'take-control', 'takeSandboxControl', 'Take control of a sandbox workspace for this machine', [pos('id')]),
  // app
  read('app', 'update', 'appUpdateState', 'The « new version installed » state'),
  write('app', 'relaunch', 'relaunchInstalled', 'Relaunch into the installed version'),
  read('app', 'claude-update', 'claudeCodeUpdateState', 'The « Claude Code update available » state'),
  write('app', 'claude-update-run', 'runClaudeCodeUpdate', 'Run `claude update` (resolves when it ended)'),
  write('app', 'claude-update-ack', 'ackClaudeCodeUpdate', 'Dismiss the Claude Code update notice'),
  read('app', 'env', 'getEnvStatus', 'The environment status (tools the app needs)'),
  read('app', 'usage', 'getUsage', "The signed-in account's rolling 5h / 7d usage windows"),
  // log
  read('log', 'path', 'logPath', 'Absolute path of the diagnostic log file'),
  read('log', 'level', 'logLevel', 'The active minimum log level'),
];
