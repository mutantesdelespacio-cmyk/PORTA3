import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioEngine, EngineLiveTelemetry, EngineUiSnapshot } from '../engine/AudioEngine';
import { MachineId, MonitoringMode, RecordingMode } from '../machines/Machine';
import { listRegisteredMachines } from '../machines/MachineRegistry';
import { ChannelMixerState } from '../session/Session';
import { UniversalProcessorType } from '../dsp/effects/UniversalProcessorCatalog';
import { UniversalRoutingGraphConfig } from '../routing/UniversalRoutingTypes';
import { CassetteBay244 } from '../ui/cassette/CassetteBay244';
import { MeterBridge244 } from '../ui/meters/MeterBridge244';
import { ChannelStrip244 } from '../ui/mixer/ChannelStrip244';
import { MasterCuePanel244 } from '../ui/mixer/MasterCuePanel244';
import { FxDockTarget, UniversalFxDock } from '../ui/routing/UniversalFxDock';
import { TransportPanel244 } from '../ui/transport/TransportPanel244';

const BounceDialog = React.lazy(() =>
  import('../ui/dialogs/BounceDialog').then((m) => ({ default: m.BounceDialog }))
);
const CassetteSessionDialog = React.lazy(() =>
  import('../ui/dialogs/CassetteSessionDialog').then((m) => ({ default: m.CassetteSessionDialog }))
);
const ConfirmFourChEraseModal = React.lazy(() =>
  import('../ui/dialogs/ConfirmFourChEraseModal').then((m) => ({ default: m.ConfirmFourChEraseModal }))
);
const MixdownDialog = React.lazy(() =>
  import('../ui/dialogs/MixdownDialog').then((m) => ({ default: m.MixdownDialog }))
);
const TechnicalAuditDialog = React.lazy(() =>
  import('../ui/dialogs/TechnicalAuditDialog').then((m) => ({ default: m.TechnicalAuditDialog }))
);
const UniversalRoutingDialog = React.lazy(() =>
  import('../ui/dialogs/UniversalRoutingDialog').then((m) => ({ default: m.UniversalRoutingDialog }))
);

type MobileModuleTab = 'mixer' | 'transport' | 'master' | 'fx';

export const App: React.FC = () => {
  const engineRef = useRef<AudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new AudioEngine();
  }
  const engine = engineRef.current;
  const fxDockRef = useRef<HTMLDivElement>(null);

  const [snapshot, setSnapshot] = useState<EngineUiSnapshot>(() => engine.getSnapshot());
  const [mobileTab, setMobileTab] = useState<MobileModuleTab>('mixer');
  const [fxDockTarget, setFxDockTarget] = useState<FxDockTarget>('ch-1');
  const [recordingError, setRecordingError] = useState<string | null>(null);

  const [confirmEraseState, setConfirmEraseState] = useState<{
    open: boolean;
    message: string;
    pendingAction: 'record' | 'ready' | 'punch';
  }>({ open: false, message: '', pendingAction: 'record' });

  const [openDialog, setOpenDialog] = useState<
    null | 'cassettes' | 'bounce' | 'mixdown' | 'audit' | 'routing'
  >(null);

  const refreshSnapshot = useCallback(() => {
    setSnapshot(engine.getSnapshot());
  }, [engine]);

  const subscribeLiveTelemetry = useCallback(
    (cb: (live: EngineLiveTelemetry) => void) => engine.subscribeLiveTelemetry(cb),
    [engine]
  );

  // Sync discrete App snapshot ONLY when transport state or channel overload LEDs transition
  // (continuous meters & tape counter/spools update locally inside MeterBridge244 & CassetteBay244).
  useEffect(() => {
    let lastState = snapshot.session.transport.state;
    const leds = snapshot.telemetry.channelOverloadLeds;
    let lastOverloadMask =
      (leds[0] ? 1 : 0) | (leds[1] ? 2 : 0) | (leds[2] ? 4 : 0) | (leds[3] ? 8 : 0);

    const unsubscribe = engine.subscribeLiveTelemetry((live) => {
      const nextState = live.transport.state;
      const o = live.telemetry.channelOverloadLeds;
      const nextMask = (o[0] ? 1 : 0) | (o[1] ? 2 : 0) | (o[2] ? 4 : 0) | (o[3] ? 8 : 0);
      if (nextState !== lastState || nextMask !== lastOverloadMask) {
        lastState = nextState;
        lastOverloadMask = nextMask;
        setSnapshot(engine.getSnapshot());
      }
    });

    return () => {
      unsubscribe();
      engine.dispose();
    };
    // Subscribe once for the lifetime of the engine instance
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  const handleRecordAction = useCallback(
    async (kind: 'record' | 'ready' | 'punch', destructiveConfirmed = false) => {
      setRecordingError(null);
      if (kind === 'ready') {
        const res = engine.pressRecordReady(destructiveConfirmed);
        if (!res.ok) {
          if (res.requiresDestructiveConfirmation && res.warningMessage) {
            setConfirmEraseState({
              open: true,
              message: res.warningMessage,
              pendingAction: 'ready',
            });
          } else {
            setRecordingError(res.errorMessage ?? 'No se pudo armar la grabación.');
          }
        }
        refreshSnapshot();
        return;
      }

      const res =
        kind === 'punch'
          ? await engine.togglePunchInOut(destructiveConfirmed)
          : await engine.startOrPunchInRecord(destructiveConfirmed);

      if (!res.ok) {
        if (res.requiresDestructiveConfirmation && res.warningMessage) {
          setConfirmEraseState({
            open: true,
            message: res.warningMessage,
            pendingAction: kind,
          });
        } else {
          setRecordingError(res.errorMessage ?? 'No se pudo iniciar la grabación.');
        }
      }
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  // Keyboard shortcut [P] + optional Web MIDI Sustain Pedal footswitch for Punch In/Out (Spec 15 & 16.2)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.code === 'KeyP' && !e.repeat && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        void handleRecordAction('punch');
      }
    };
    window.addEventListener('keydown', onKeyDown);

    let midiAccessRef: MIDIAccess | null = null;
    if (typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator) {
      void navigator
        .requestMIDIAccess()
        .then((access) => {
          midiAccessRef = access;
          for (const input of access.inputs.values()) {
            input.onmidimessage = (ev: MIDIMessageEvent) => {
              const data = ev.data;
              if (!data || data.length < 3) return;
              const status = data[0] & 0xf0;
              const cc = data[1];
              const val = data[2];
              if (status === 0xb0 && cc === 64 && val >= 64) {
                void handleRecordAction('punch');
              }
            };
          }
        })
        .catch(() => {
          // Web MIDI optional in browser
        });
    }

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (midiAccessRef) {
        for (const input of midiAccessRef.inputs.values()) {
          input.onmidimessage = null;
        }
      }
    };
  }, [handleRecordAction]);

  const { session, cassette, reelGeometry, telemetry, hardwareConfig } = snapshot;
  const availableMachines = useMemo(
    () => listRegisteredMachines().filter((m) => m.implementationStatus === 'full-dsp'),
    []
  );
  const activeMachineId = hardwareConfig.identity.machineId;
  const isTeac144 = activeMachineId === 'teac-144';
  const chassisThemeClass = isTeac144 ? 'chassis-teac-144' : 'chassis-tascam-244';
  const speedText = Math.abs(hardwareConfig.tapeSpeed.nominalSpeedIps - 1.875) < 0.05 ? '1⅞ ips' : '3¾ ips';

  const channelFxCounts = useMemo(() => {
    const counts = [0, 0, 0, 0];
    for (let ch = 1; ch <= 4; ch++) {
      let n = 0;
      for (const conn of snapshot.universalRouting.connections) {
        if (
          conn.type === 'insert' &&
          !conn.chainBypassed &&
          (conn.sourceNodeId.startsWith(`ch-${ch}:`) || conn.sourceNodeId === `tape-${ch}:tape-playback`)
        ) {
          for (const sid of conn.processorSlotIds ?? []) {
            const slot = snapshot.universalRouting.processorSlots.find((s) => s.id === sid);
            if (slot && !slot.bypassed && slot.processorType !== 'bypass') n++;
          }
        }
      }
      counts[ch - 1] = n;
    }
    return counts;
  }, [snapshot.universalRouting]);

  const handleSelectMachine = useCallback(
    (targetId: MachineId) => {
      if (targetId === activeMachineId) return;
      engine.selectMachine(targetId);
      setRecordingError(null);
      refreshSnapshot();
    },
    [activeMachineId, engine, refreshSnapshot]
  );

  const handleFocusChannelFx = useCallback((channelIndex: number) => {
    const target = (`ch-${channelIndex + 1}`) as FxDockTarget;
    setFxDockTarget(target);
    setMobileTab('fx');
    fxDockRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const channelHandlers = useMemo(
    () =>
      [0, 1, 2, 3].map((idx) => ({
        onOpenFx: () => handleFocusChannelFx(idx),
        onChange: (next: ChannelMixerState) => {
          engine.updateChannel(idx, next);
          refreshSnapshot();
        },
        onAccessInsertChange: (ins: UniversalProcessorType) => {
          engine.setChannelAccessInsert(idx, ins);
          refreshSnapshot();
        },
        onImportAudioFile: async (file: File) => {
          await engine.importAudioFileToTrack(idx as 0 | 1 | 2 | 3, file);
          refreshSnapshot();
        },
      })),
    [engine, handleFocusChannelFx, refreshSnapshot]
  );

  const handleToggleDbx = useCallback(
    (enabled: boolean) => {
      engine.setDbxEnabled(enabled);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeRecordingMode = useCallback(
    (mode: RecordingMode) => {
      engine.setRecordingMode(mode);
      setRecordingError(null);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleConnectMicrophone = useCallback(async () => {
    const res = await engine.connectMicrophone();
    if (!res.ok && res.error) {
      setRecordingError(res.error);
    }
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleSetSourceMode = useCallback(
    async (mode: 'microphone' | 'test-synth') => {
      await engine.setExternalSourceMode(mode);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleSetPhysicalInputs = useCallback(
    (count: number) => {
      engine.setAvailablePhysicalInputs(count);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleTriggerSynthNote = useCallback(
    async (freq: number) => {
      await engine.triggerTestSynthNote(freq, 0.45);
    },
    [engine]
  );

  const handleResetCounter = useCallback(() => {
    engine.resetZeroCounter();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleZeroReturn = useCallback(() => {
    engine.zeroReturn();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleChangePitch = useCallback(
    (frac: number) => {
      engine.setPitch(frac);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeFormulation = useCallback(
    (formId: 'tdk-sa' | 'maxell-udxl-ii') => {
      engine.setCassetteFormulation(formId);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handlePlay = useCallback(async () => {
    setRecordingError(null);
    await engine.play();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleStop = useCallback(() => {
    setRecordingError(null);
    engine.stop();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handlePause = useCallback(() => {
    engine.pause();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleRewind = useCallback(() => {
    engine.rewind();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleFastForward = useCallback(() => {
    engine.fastForward();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleRecordReady = useCallback(() => {
    void handleRecordAction('ready');
  }, [handleRecordAction]);

  const handleRecordOrPunchIn = useCallback(() => {
    const curState = engine.getSnapshot().session.transport.state;
    const kind = curState === 'RECORD' || curState === 'PLAY' ? 'punch' : 'record';
    void handleRecordAction(kind);
  }, [engine, handleRecordAction]);

  const handleUpdateChannelCue = useCallback(
    (idx: number, patch: Partial<ChannelMixerState>) => {
      const cur = engine.getSnapshot().session.mixer.channels[idx];
      engine.updateChannel(idx, { ...cur, ...patch });
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeMonitoringMode = useCallback(
    (mode: MonitoringMode) => {
      engine.setMonitoringMode(mode);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeMasterFader = useCallback(
    (val: number) => {
      engine.setMasterFader(val);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeAuxReturnGain = useCallback(
    (val: number) => {
      engine.setAuxReturnGain(val);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleToggleAuxLoopback = useCallback(
    (enabled: boolean) => {
      engine.setAuxLoopback(enabled);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangePhonesLevel = useCallback(
    (val: number) => {
      engine.setPhonesLevel(val);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeRouting = useCallback(
    (next: UniversalRoutingGraphConfig) => {
      engine.updateUniversalRouting(next);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleUpdateSlotParams = useCallback(
    (slotId: string, params: Record<string, number>, bypassed?: boolean) => {
      engine.updateUniversalSlotParams(slotId, params, bypassed);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleUpdateConnectionParams = useCallback(
    (
      connId: string,
      patch: {
        enabled?: boolean;
        gain?: number;
        pan?: number;
        preFader?: boolean;
        insertTap?: 'pre-insert' | 'post-insert';
        chainBypassed?: boolean;
      }
    ) => {
      engine.updateUniversalConnectionParams(connId, patch);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleUpdateReturnState = useCallback(
    (
      retId: string,
      patch: {
        volume?: number;
        pan?: number;
        mute?: boolean;
        solo?: boolean;
        chainBypassed?: boolean;
      }
    ) => {
      engine.updateUniversalReturnState(retId, patch);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleOpenAdvancedMatrix = useCallback(() => {
    setOpenDialog('routing');
  }, []);

  // Determine which tracks are currently armed by mixer routing
  const isTrackArmed = (trackIdx: number): boolean => {
    if (session.recordingMode === 'four-channel') {
      return trackIdx < snapshot.availablePhysicalInputs;
    }
    const targetTrackNum = trackIdx + 1;
    return session.mixer.channels.some(
      (c) => c.busLAssign === targetTrackNum || c.busRAssign === targetTrackNum
    );
  };

  return (
    <div className={`min-h-screen bg-[#0e1013] text-stone-100 flex flex-col ${chassisThemeClass}`}>
      {/* Top Bar Contract: 3 zones (1-line brand wordmark, concise text nav links, 1 primary CTA) */}
      <header className="border-b border-white/10 bg-[#14161a] px-4 sm:px-6 py-2.5 flex items-center justify-between gap-8">
        <span className="font-display font-bold text-base sm:text-lg tracking-wider text-stone-100 whitespace-nowrap shrink-0">
          {hardwareConfig.identity.displayName.toUpperCase()}
        </span>

        <nav
          aria-label="Navegación principal"
          className="hidden md:flex items-center gap-6 text-xs font-medium text-stone-300"
        >
          <button
            type="button"
            onClick={() => setOpenDialog('cassettes')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cassettes y Sesiones
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('bounce')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Bounce
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('routing')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Ruteo Avanzado
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('audit')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Auditoría Cinta
          </button>
        </nav>

        <button
          type="button"
          onClick={() => setOpenDialog('mixdown')}
          className="px-4 py-2 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[3px] hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Exportar Mixdown
        </button>
      </header>

      {/* CASE Workspace Toolbar: Model Switcher + Unboxed Session/Format Metadata */}
      <div className="border-b border-white/10 bg-[#111317] px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Selector de modelo de portaestudio en CASE"
            className="flex items-center bg-[#0b0d10] p-0.5 rounded-[3px] border border-white/15 shrink-0"
          >
            {availableMachines.map((m) => {
              const active = m.machineId === activeMachineId;
              return (
                <button
                  key={m.machineId}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectMachine(m.machineId)}
                  className={`px-3 py-1 text-[10.5px] font-display font-bold tracking-wider rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? isTeac144
                        ? 'bg-[#e3dac7] text-[#1c1813]'
                        : 'bg-amber-500 text-[#14161a]'
                      : 'text-stone-400 hover:text-stone-100'
                  }`}
                >
                  {m.displayName.replace(' Portastudio', '').toUpperCase()} ({m.releaseYear})
                </button>
              );
            })}
          </div>

          <div className="hidden sm:flex items-center gap-2 text-[11px] font-mono text-stone-400 tabular-nums">
            <span>{session.productionMetadata?.title || cassette.shellState.label}</span>
            <span aria-hidden="true">·</span>
            <span>{cassette.lengthCode}</span>
            <span aria-hidden="true">·</span>
            <span>{speedText}</span>
            <span aria-hidden="true">·</span>
            <span>48 kHz / 24-bit PCM</span>
          </div>
        </div>

        {/* Mobile secondary actions */}
        <div className="flex md:hidden items-center gap-3 text-[11px] font-medium text-stone-300 overflow-x-auto">
          <button
            type="button"
            onClick={() => setOpenDialog('cassettes')}
            className="hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Sesiones
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('bounce')}
            className="hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Bounce
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('routing')}
            className="hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Matriz FX
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('audit')}
            className="hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Auditoría
          </button>
        </div>

        <span className="hidden lg:inline text-[11px] font-mono text-stone-400 whitespace-nowrap">
          Contenedor CASE · Estado independiente por máquina
        </span>
      </div>

      {/* Tablet/Mobile Panel Switcher */}
      <div className="lg:hidden px-3 pt-2.5">
        <div className="grid grid-cols-4 gap-1 p-1 bg-[#16191e] rounded-[4px] border border-white/10">
          {(
            [
              { id: 'mixer', label: 'Mixer 1–4' },
              { id: 'transport', label: 'Cassette' },
              { id: 'master', label: 'Master' },
              { id: 'fx', label: 'Rack FX' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setMobileTab(t.id)}
              className={`py-2 text-[11px] font-display font-bold rounded-[3px] whitespace-nowrap cursor-pointer ${
                mobileTab === t.id ? 'bg-amber-500 text-[#14161a]' : 'text-stone-300'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Single-Screen Console Chassis (Wood Cheeks + Upper Console + Integrated Universal FX Dock) */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto p-3 sm:p-4 flex items-stretch">
        <div className="w-full flex rounded-[6px] overflow-hidden border border-black/80 shadow-[0_24px_60px_rgba(0,0,0,0.65)] bg-[#17191e]">
          {/* Left Wood Cheek (Oiled Walnut for 244, Honey Teak for 144) */}
          <div className="hidden sm:block w-3.5 machine-cheek border-r border-black/75 shrink-0" />

          {/* Console Interior: Upper 2-Column Hardware Console + Lower Integrated Universal FX Rack */}
          <div className="flex-1 flex flex-col min-w-0">
            <div className="grid grid-cols-1 lg:grid-cols-[590px_1fr] min-w-0">
              {/* LEFT ZONE: Machine Faceplate 4-Channel Mixer */}
              <div
                className={`machine-faceplate border-b lg:border-b-0 lg:border-r border-[#121418] overflow-x-auto ${
                  mobileTab === 'mixer' ? 'block' : 'hidden lg:block'
                }`}
              >
                <div
                  className={`px-3 py-1.5 border-b border-black/50 flex items-center justify-between gap-2 text-[10px] font-mono ${
                    isTeac144 ? 'bg-[#26211b] text-stone-200' : 'bg-[#1f2229] text-stone-300'
                  }`}
                >
                  <span>
                    {isTeac144
                      ? 'TEAC 144 · MEZCLADOR DE 4 CANALES'
                      : 'TASCAM 244 · SECCIÓN DE MEZCLA 4 CANALES'}
                  </span>
                  <span className="text-amber-300 whitespace-nowrap">
                    {hardwareConfig.equalizer.topology === 'two-band-shelving'
                      ? 'BAXANDALL ±10dB · DOLBY B'
                      : 'PARAMÉTRICO ±15dB · DBX II'}
                    {' · '}
                    {session.recordingMode === 'sync' ? 'SYNC (BUS L/R)' : '4 CH REC'}
                  </span>
                </div>

                <div className="grid grid-cols-4 min-w-[576px]">
                  {session.mixer.channels.map((ch, idx) => (
                    <ChannelStrip244
                      key={ch.id}
                      channelIndex={idx}
                      state={ch}
                      allChannels={session.mixer.channels}
                      recordingMode={session.recordingMode}
                      availablePhysicalInputs={snapshot.availablePhysicalInputs}
                      accessInsert={snapshot.accessInserts[idx]}
                      overloadLedLit={telemetry.channelOverloadLeds[idx]}
                      isArmedForRec={isTrackArmed(idx)}
                      isActivelyRecording={
                        session.transport.state === 'RECORD' && isTrackArmed(idx)
                      }
                      hasRecordedAudio={session.tracks[idx].recordings.length > 0}
                      hardwareConfig={hardwareConfig}
                      activeFxCount={channelFxCounts[idx]}
                      onOpenChannelFx={channelHandlers[idx].onOpenFx}
                      onChange={channelHandlers[idx].onChange}
                      onAccessInsertChange={channelHandlers[idx].onAccessInsertChange}
                      onImportAudioFile={channelHandlers[idx].onImportAudioFile}
                    />
                  ))}
                </div>
              </div>

              {/* RIGHT ZONE: Meter Bridge + Cassette Deck + Transport + Master/Cue */}
              <div className="p-2.5 sm:p-3 flex flex-col gap-2.5 bg-[#15171c]">
                <div
                  className={`flex flex-col gap-2.5 ${
                    mobileTab === 'transport' ? 'flex' : 'hidden lg:flex'
                  }`}
                >
                  <MeterBridge244
                    telemetry={telemetry}
                    subscribeLiveTelemetry={subscribeLiveTelemetry}
                    dbxEnabled={session.mixer.dbxGlobalEnabled}
                    recordingMode={session.recordingMode}
                    externalSourceMode={snapshot.externalSourceMode}
                    micConnected={snapshot.micConnected}
                    availablePhysicalInputs={snapshot.availablePhysicalInputs}
                    hardwareConfig={hardwareConfig}
                    onToggleDbx={handleToggleDbx}
                    onChangeRecordingMode={handleChangeRecordingMode}
                    onConnectMicrophone={handleConnectMicrophone}
                    onSetSourceMode={handleSetSourceMode}
                    onSetPhysicalInputs={handleSetPhysicalInputs}
                    onTriggerSynthNote={handleTriggerSynthNote}
                  />

                  <CassetteBay244
                    cassette={cassette}
                    transport={session.transport}
                    reelGeometry={reelGeometry}
                    subscribeLiveTelemetry={subscribeLiveTelemetry}
                    tracks={session.tracks}
                    hardwareConfig={hardwareConfig}
                    onResetCounter={handleResetCounter}
                    onZeroReturn={handleZeroReturn}
                    onChangePitch={handleChangePitch}
                    onChangeFormulation={handleChangeFormulation}
                  />
                </div>

                <div
                  className={`flex flex-col gap-2.5 ${
                    mobileTab === 'transport' ? 'flex' : 'hidden lg:flex'
                  }`}
                >
                  <TransportPanel244
                    transport={session.transport}
                    pedalArmed={snapshot.pedalArmed}
                    recordingError={recordingError}
                    hardwareConfig={hardwareConfig}
                    onPlay={handlePlay}
                    onStop={handleStop}
                    onPause={handlePause}
                    onRewind={handleRewind}
                    onFastForward={handleFastForward}
                    onRecordReady={handleRecordReady}
                    onRecordOrPunchIn={handleRecordOrPunchIn}
                  />
                </div>

                <div className={mobileTab === 'master' ? 'block' : 'hidden lg:block'}>
                  <MasterCuePanel244
                    channels={session.mixer.channels}
                    monitoringMode={session.monitoringMode}
                    masterFader={session.mixer.masterFader}
                    auxReturnGain={snapshot.auxReturnGain}
                    auxLoopback={snapshot.auxLoopback}
                    phonesLevel={snapshot.phonesLevel}
                    hardwareConfig={hardwareConfig}
                    onUpdateChannelCue={handleUpdateChannelCue}
                    onChangeMonitoringMode={handleChangeMonitoringMode}
                    onChangeMasterFader={handleChangeMasterFader}
                    onChangeAuxReturnGain={handleChangeAuxReturnGain}
                    onToggleAuxLoopback={handleToggleAuxLoopback}
                    onChangePhonesLevel={handleChangePhonesLevel}
                  />
                </div>
              </div>
            </div>

            {/* INTEGRATED LOWER RACK: Universal Effects & Sends Dock (Directly on Console) */}
            <div
              ref={fxDockRef}
              className={mobileTab === 'fx' ? 'block' : 'hidden lg:block'}
            >
              <UniversalFxDock
                routing={snapshot.universalRouting}
                machineProfile={snapshot.machineProfile}
                selectedTarget={fxDockTarget}
                onSelectTarget={setFxDockTarget}
                onChangeRouting={handleChangeRouting}
                onUpdateSlotParams={handleUpdateSlotParams}
                onUpdateConnectionParams={handleUpdateConnectionParams}
                onUpdateReturnState={handleUpdateReturnState}
                onOpenAdvancedMatrix={handleOpenAdvancedMatrix}
              />
            </div>
          </div>

          {/* Right Wood Cheek */}
          <div className="hidden sm:block w-3.5 machine-cheek border-l border-black/75 shrink-0" />
        </div>
      </main>

      {/* Secondary Modals (Lazy-loaded & conditionally mounted on demand) */}
      <Suspense fallback={null}>
        {confirmEraseState.open && (
          <ConfirmFourChEraseModal
            open
            message={confirmEraseState.message}
            onCancel={() => setConfirmEraseState((prev) => ({ ...prev, open: false }))}
            onConfirmEraseAndRecord={() => {
              const action = confirmEraseState.pendingAction;
              setConfirmEraseState((prev) => ({ ...prev, open: false }));
              void handleRecordAction(action, true);
            }}
          />
        )}

        {openDialog === 'bounce' && (
          <BounceDialog
            open
            tracks={session.tracks}
            recordingMode={session.recordingMode}
            history={session.history}
            hardwareConfig={hardwareConfig}
            onClose={() => setOpenDialog(null)}
            onExecuteBounce={(sources, target) => {
              const res = engine.bounceTracks(sources, target);
              refreshSnapshot();
              return res;
            }}
          />
        )}

        {openDialog === 'mixdown' && (
          <MixdownDialog
            open
            hardwareConfig={hardwareConfig}
            onClose={() => setOpenDialog(null)}
            onRenderMixdown={(deviceUsed) => {
              const res = engine.renderStereoMixdown(deviceUsed);
              refreshSnapshot();
              return res;
            }}
            onReRecordExternalToTracks={(support, pair) => {
              const res = engine.importExternalMixdownToTrackPair(support, pair);
              refreshSnapshot();
              return res;
            }}
          />
        )}

        {openDialog === 'cassettes' && (
          <CassetteSessionDialog
            open
            currentSession={session}
            currentCassette={cassette}
            hardwareConfig={hardwareConfig}
            getCurrentCassetteBundle={() => engine.getCassetteBundle()}
            exportCurrentCassetteJson={() => engine.exportPortableCassetteJson()}
            onClose={() => setOpenDialog(null)}
            onInsertNewBlankCassette={(params) => {
              engine.insertNewBlankCassette(params);
              refreshSnapshot();
            }}
            onInsertCassetteBundle={(bundle) => {
              const res = engine.insertCassetteBundle(bundle);
              refreshSnapshot();
              return res;
            }}
            onLoadFullSession={(sess, bundle) => {
              engine.loadFullSession(sess, bundle);
              refreshSnapshot();
            }}
            onResetToDemo={() => {
              engine.resetToDemoCassette();
              refreshSnapshot();
            }}
          />
        )}

        {openDialog === 'audit' && (
          <TechnicalAuditDialog
            open
            cassette={cassette}
            currentPositionMeters={session.transport.positionMeters}
            hardwareConfig={snapshot.hardwareConfig}
            onClose={() => setOpenDialog(null)}
            onSimulateStorageAging={(years, tempC, humidityPct) => {
              const res = engine.simulateStorageAging(years, tempC, humidityPct);
              refreshSnapshot();
              return res;
            }}
            onAddPhysicalDefect={(params) => {
              engine.addPhysicalDefectAtCurrentPosition(params);
              refreshSnapshot();
            }}
            onRemovePhysicalDefect={(id) => {
              engine.removePhysicalDefect(id);
              refreshSnapshot();
            }}
          />
        )}

        {openDialog === 'routing' && (
          <UniversalRoutingDialog
            open
            routing={snapshot.universalRouting}
            machineProfile={snapshot.machineProfile}
            telemetry={telemetry}
            subscribeLiveTelemetry={subscribeLiveTelemetry}
            channels={session.mixer.channels}
            recordingMode={session.recordingMode}
            onClose={() => setOpenDialog(null)}
            onChangeRouting={handleChangeRouting}
            onUpdateSlotParams={handleUpdateSlotParams}
            onUpdateConnectionParams={handleUpdateConnectionParams}
            onUpdateReturnState={handleUpdateReturnState}
            onResetRouting={() => {
              engine.resetUniversalRouting();
              refreshSnapshot();
            }}
          />
        )}
      </Suspense>
    </div>
  );
};

export default App;
