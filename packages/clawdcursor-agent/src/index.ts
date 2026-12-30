/**
 * clawdcursor-agent: the optional developer add-on behind `clawdcursor task`, `clawdcursor logs` and `clawdcursor realtime`.
 * clawdcursor core loads it (same version as core) from ~/.clawdcursor/addons once the owner agreed to download it.
 */
export { runTask, resolveRunner, type CoreContext, type TaskOptions, type TaskResult } from './task';
export { runLogs, type LogsOptions } from './logs';
export { codexModels, detectClaude, detectCodex, keyUse, onPlan, signIn, type CliStatus, type ModelChoice } from './detect';
export { readConfig, configPath, RUNNERS, type AgentConfig, type Runner } from './config';
export { ANTHROPIC_DEFAULT_MODEL } from './api';
export { runVoice, type VoiceOptions } from './voice/run';
export { readRealtimeConfig, writeRealtimeConfig, realtimeConfigPath, modelLabel, CLAUDE_MODELS, type RealtimeConfig } from './voice/config';
export { runHotkey } from './voice/hotkey-cmd';
export { readWakeStatus, WAKE_MAX_DECODE_MS } from './voice/wake';
