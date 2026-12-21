/**
 * Shared Typert RPC descriptors for `devecoPanel` (used on both Host `ctx.typert.register`
 * and Client `ctx.remote.$mount`), enabling zero-port Electron IPC + WebSocket RPC
 * across Electron DSH Desktop and `dsh web`.
 */

import { isParallelControlRequest } from './types.js';

const PACKAGE_NAME = 'dsh-deveco-device';
const SERVICE_NAME = 'devecoPanel';

/** Minimal TypertSchema-compatible pass-through codec (avoids pulling zod into Host runtime). */
function createAnyCodec(typeSymbol: string, jsonSchema?: Record<string, unknown>) {
  const schema = {
    safeParse(value: unknown) {
      return { success: true as const, data: value };
    },
    parse(value: unknown) {
      return value;
    },
  };
  return {
    mode: 'strict' as const,
    typeSymbol,
    create: () => schema,
    ...(jsonSchema ? { jsonSchema } : {}),
  };
}

const parallelControlCodec = {
  mode: 'strict' as const,
  typeSymbol: `${PACKAGE_NAME}#ParallelControlRequest`,
  create: () => ({
    safeParse(value: unknown) {
      return isParallelControlRequest(value)
        ? { success: true as const, data: value }
        : { success: false as const, error: { issues: [{ path: [], message: 'Invalid parallel control request' }] } };
    },
    parse(value: unknown) {
      if (!isParallelControlRequest(value)) throw new TypeError('Invalid parallel control request');
      return value;
    },
  }),
};

function createStringCodec(typeSymbol: string) {
  const schema = {
    safeParse(value: unknown) {
      if (typeof value === 'string') {
        return { success: true as const, data: value };
      }
      return {
        success: false as const,
        error: { issues: [{ path: [], message: 'Expected string' }] },
      };
    },
    parse(value: unknown) {
      if (typeof value !== 'string') throw new Error('Expected string');
      return value;
    },
  };
  return {
    mode: 'strict' as const,
    typeSymbol,
    create: () => schema,
    jsonSchema: { type: 'string' },
  };
}

function createOptionalStringCodec(typeSymbol: string) {
  const schema = {
    safeParse(value: unknown) {
      if (value === undefined || typeof value === 'string') {
        return { success: true as const, data: value };
      }
      return {
        success: false as const,
        error: { issues: [{ path: [], message: 'Expected optional string' }] },
      };
    },
    parse(value: unknown) {
      if (value !== undefined && typeof value !== 'string') throw new Error('Expected optional string');
      return value;
    },
  };
  return {
    mode: 'strict' as const,
    typeSymbol,
    create: () => schema,
    jsonSchema: { type: 'string' },
  };
}

function createOptionalBooleanCodec(typeSymbol: string) {
  const schema = {
    safeParse(value: unknown) {
      if (value === undefined || typeof value === 'boolean') {
        return { success: true as const, data: value };
      }
      return {
        success: false as const,
        error: { issues: [{ path: [], message: 'Expected optional boolean' }] },
      };
    },
    parse(value: unknown) {
      if (value !== undefined && typeof value !== 'boolean') throw new Error('Expected optional boolean');
      return value;
    },
  };
  return {
    mode: 'strict' as const,
    typeSymbol,
    create: () => schema,
    jsonSchema: { type: 'boolean' },
  };
}

const sessionIdParam = {
  name: 'sessionId',
  wire: 'sessionId',
  description: 'DSH session identifier.',
  source: 'json' as const,
  codec: createStringCodec(`${PACKAGE_NAME}#SessionId`),
  strictCodec: createStringCodec(`${PACKAGE_NAME}#SessionId`),
};

export const DEVECO_PANEL_DESCRIPTORS = [
  {
    id: `${PACKAGE_NAME}#${SERVICE_NAME}/getSnapshot`,
    service: SERVICE_NAME,
    namespace: SERVICE_NAME,
    method: 'getSnapshot',
    description: 'Read live drvport 23-step pipeline, WSL bridge, hook traces, and host serial ports snapshot.',
    invocation: { kind: 'direct' as const },
    parameters: [
      sessionIdParam,
      {
        name: 'forceRefresh',
        wire: 'forceRefresh',
        description: 'Bypass short-lived caches (e.g. host serial port list) when true.',
        source: 'json' as const,
        acceptsUndefined: true,
        codec: createOptionalBooleanCodec(`${PACKAGE_NAME}#forceRefresh`),
        strictCodec: createOptionalBooleanCodec(`${PACKAGE_NAME}#forceRefresh`),
      },
    ],
    result: createAnyCodec(`${PACKAGE_NAME}#DashboardSnapshot`),
  },
  {
    id: `${PACKAGE_NAME}#${SERVICE_NAME}/setWslBinding`,
    service: SERVICE_NAME,
    namespace: SERVICE_NAME,
    method: 'setWslBinding',
    description: 'Persist WSL distro and Linux working directory binding for the active workspace.',
    invocation: { kind: 'direct' as const },
    parameters: [
      sessionIdParam,
      {
        name: 'distro',
        wire: 'distro',
        description: 'Target WSL distribution name.',
        source: 'json' as const,
        codec: createStringCodec(`${PACKAGE_NAME}#distro`),
        strictCodec: createStringCodec(`${PACKAGE_NAME}#distro`),
      },
      {
        name: 'linuxWorkdir',
        wire: 'linuxWorkdir',
        description: 'Target Linux working directory inside WSL.',
        source: 'json' as const,
        codec: createStringCodec(`${PACKAGE_NAME}#linuxWorkdir`),
        strictCodec: createStringCodec(`${PACKAGE_NAME}#linuxWorkdir`),
      },
    ],
    result: createAnyCodec(`${PACKAGE_NAME}#SetWslBindingResult`),
  },
  {
    id: `${PACKAGE_NAME}#${SERVICE_NAME}/runEnvCheck`,
    service: SERVICE_NAME,
    namespace: SERVICE_NAME,
    method: 'runEnvCheck',
    description: 'Probe WSL toolchain, Node/Python/SCons readiness, and `hm2b platform check <platform>`.',
    invocation: { kind: 'direct' as const },
    parameters: [
      sessionIdParam,
      {
        name: 'platform',
        wire: 'platform',
        description: 'Optional platform id (defaults to d21x).',
        source: 'json' as const,
        acceptsUndefined: true,
        codec: createOptionalStringCodec(`${PACKAGE_NAME}#platform`),
        strictCodec: createOptionalStringCodec(`${PACKAGE_NAME}#platform`),
      },
    ],
    result: createAnyCodec(`${PACKAGE_NAME}#WslEnvironmentReport`),
  },
  {
    id: `${PACKAGE_NAME}#${SERVICE_NAME}/installPack`,
    service: SERVICE_NAME,
    namespace: SERVICE_NAME,
    method: 'installPack',
    description: 'Install the verbatim 611-file drvport capability pack into the session WSL/local target.',
    invocation: { kind: 'direct' as const },
    parameters: [
      sessionIdParam,
      {
        name: 'force',
        wire: 'force',
        description: 'Force overwrite across engine version mismatches.',
        source: 'json' as const,
        acceptsUndefined: true,
        codec: createOptionalBooleanCodec(`${PACKAGE_NAME}#force`),
        strictCodec: createOptionalBooleanCodec(`${PACKAGE_NAME}#force`),
      },
    ],
    result: createAnyCodec(`${PACKAGE_NAME}#DrvportInstallResult`),
  },
  {
    id: `${PACKAGE_NAME}#${SERVICE_NAME}/dispatchAction`,
    service: SERVICE_NAME,
    namespace: SERVICE_NAME,
    method: 'dispatchAction',
    description: 'Execute a panel control action linked to the live DSH session (hm2b-run/pause/resume/cancel).',
    invocation: { kind: 'direct' as const },
    parameters: [
      sessionIdParam,
      {
        name: 'action',
        wire: 'action',
        description: 'Structured panel control action payload.',
        source: 'json' as const,
        codec: createAnyCodec(`${PACKAGE_NAME}#PanelActionRequest`),
        strictCodec: createAnyCodec(`${PACKAGE_NAME}#PanelActionRequest`),
      },
    ],
    result: createAnyCodec(`${PACKAGE_NAME}#PanelActionResponse`),
  },
  {
    id: `${PACKAGE_NAME}#${SERVICE_NAME}/controlParallel`,
    service: SERVICE_NAME,
    namespace: SERVICE_NAME,
    method: 'controlParallel',
    description: 'Configure drvport parallel subagent settings or interrupt a running worker/wave.',
    invocation: { kind: 'direct' as const },
    parameters: [
      sessionIdParam,
      {
        name: 'request',
        wire: 'request',
        description: 'Parallel control request payload (set-config / cancel-worker / cancel-wave).',
        source: 'json' as const,
        codec: parallelControlCodec,
        strictCodec: parallelControlCodec,
      },
    ],
    result: createAnyCodec(`${PACKAGE_NAME}#ParallelControlResponse`),
  },
  {
    id: `${PACKAGE_NAME}#${SERVICE_NAME}/watch`,
    service: SERVICE_NAME,
    namespace: SERVICE_NAME,
    method: 'watch',
    mode: 'stream' as const,
    description: 'Subscribe to live panel refresh and auto-open signals for a session.',
    invocation: { kind: 'direct' as const },
    parameters: [sessionIdParam],
    cancellation: { parameter: 'signal' },
    result: createAnyCodec(`${PACKAGE_NAME}#PanelWatchFrame`),
  },
] as const;

export const DEVECO_TYPERT_REMOTE_CONTRIBUTION = {
  package: PACKAGE_NAME,
  descriptors: DEVECO_PANEL_DESCRIPTORS,
};

export const DEVECO_TYPERT_HOST_CONTRIBUTION = {
  package: PACKAGE_NAME,
  face: 'host' as const,
  schemas: [],
  invocations: DEVECO_PANEL_DESCRIPTORS,
  model: {
    services: [
      {
        name: SERVICE_NAME,
        namespace: SERVICE_NAME,
        summary: 'DevEco Device drvport 23-step pipeline, WSL bridge, and serial console panel service.',
        members: DEVECO_PANEL_DESCRIPTORS.map((d) => ({
          kind: 'method' as const,
          name: d.method,
          signature: d.method,
          summary: d.description,
        })),
        types: [],
      },
    ],
    events: [],
    objects: [],
  },
};
