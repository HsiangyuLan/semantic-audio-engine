export {
  STATES,
  SAB_INT32_LENGTH,
  SAB_BYTE_LENGTH,
  SIGNAL_VALUE,
  type StateKey,
} from "./sabLayout";

export {
  TIMEOUT_MS,
  MAX_TIMEOUTS_BEFORE_ALERT,
  HANDSHAKE_TIMEOUT_MS,
} from "./constants";

export {
  // ─── Phase 5.2 4-Track SSOT ───
  MAX_TRACKS,
  TRACK_STRIDE_BYTES,
  PARAMS_PER_TRACK,
  PARAM_ENUM,
  getTrackOffset,
  isValidTrackIndex,
  // ─── Phase 4.5 主 SSOT: byte-offset MEMORY_MAP ───
  MEMORY_MAP,
  CONTROL_INT32_INDEX_SIGNAL_FLAG,
  SIGNAL_RESET_AND_PLAY,
  CONTROL_INT32_INDEX_OWNER_AI,
  OWNER_USER,
  OWNER_AI,
  PARAMETER_REGION_START_BYTE,
  PARAMETER_REGION_END_BYTE,
  PARAMETER_FORWARD_COUNT,
  // ─── 向後相容 (Phase 4 之前): int32 indices, 由 MEMORY_MAP 衍生 ───
  TELEMETRY_REGION_START,
  TELEMETRY_REGION_END,
  CONTROL_REGION_START,
  CONTROL_REGION_END,
  PARAM_REGION_START,
  PARAM_REGION_END,
  SAB_TOTAL_SLOTS,
  SAB_TOTAL_BYTES,
  TELEMETRY_INDEX_RATIO_SCALED,
  TELEMETRY_INDEX_BUFFER_FILL,
  TELEMETRY_RATIO_SCALE,
  PARAM_INDEX_GAIN,
  PARAM_INDEX_CUTOFF,
  PARAM_INDEX_FILTER_MODE,
  PARAM_INDEX_GATE,
  PARAM_INDEX_RELEASE_MS,
  PARAM_INDEX_NOISE_MIX,
  PARAM_INDEX_FREQ,
  PARAM_INDEX_VELOCITY,
  PARAM_FORWARD_COUNT,
  VIBE_PRESETS,
  type VibeName,
  type VibeVector,
  isTelemetryIndex,
  isControlIndex,
  isParamIndex,
} from "./dsp_parameters";

export {
  // Phase 4 (保留，向後相容)
  type GenerativeVibe,
  PARAM_RANGES,
  GEMINI_RESPONSE_SCHEMA,
  clampGenerativeVibe,
  // Phase 5.1 DAW Session
  type TrackSynthParams,
  type NoteEvent,
  type DAWTrack,
  type DAWSession,
  GEMINI_DAW_SESSION_SCHEMA,
  DAW_SESSION_JSON_SCHEMA,
  clampDAWSession,
  getMockDAWSession,
  generateProceduralSession,
} from "./ai_schema";

export {
  type DrumTypeIndex,
  type DrumQuantizationSpec,
  type GenreMicroTimingProfile,
  GENERIC_PROFILE,
  MICRO_TIMING_MATRIX,
  JERSEY_CLUB_KICK_STEPS,
  JERSEY_CLUB_KICK_BEATS,
  sixteenthStepsToBeats,
  profileToCriticSummary,
  inferGenreProfile,
  clampDrumType,
} from "./msc/microTimingMatrix";

export {
  snapStartBeat,
  applyGenericQuantizer,
  alignmentScore,
} from "./msc/genericQuantizer";

export {
  SIXTEENTH_GRID_STEP,
  STEPS_PER_BAR,
  type StepCell,
  type StepHitEvent,
  type TrackStepData,
  beatToGlobalStep,
  globalStepToMs,
  buildTrackStepData,
  isJerseyKickStep,
} from "./msc/stepGridMapper";

export {
  type EngineMountedMessage,
  isEngineMountedMessage,
  type InitChannelMessage,
  type ParentToEngineMessage,
  type EngineReadyMessage,
  type EngineErrorMessage,
  type EngineHeartbeatMessage,
  type EngineToParentMessage,
  type StartDspMessage,
  type ShutdownMessage,
  type EngineToWorkerMessage,
  type WorkerStartedMessage,
  type WorkerErrorMessage,
  type WorkerToEngineMessage,
  isInitChannelMessage,
  isStartDspMessage,
  isShutdownMessage,
  type TransportEngageMessage,
  type TransportPlayMessage,
  type TransportPauseMessage,
  type TransportStopMessage,
  type EngineAudioResumeMessage,
  type ApplyDawSessionMessage,
  type LoadInstrumentMessage,
  type ParentToEngineCommandMessage,
  type EngineTelemetrySnapshot,
  type EngineAudioStatusMessage,
  isParentToEngineCommandMessage,
  isEngineAudioStatusMessage,
} from "./messages";
