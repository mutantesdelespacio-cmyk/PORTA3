import React, { useMemo, useState } from 'react';
import {
  getDefaultParamsForProcessor,
  getProcessorDescriptor,
  getRegisteredUniversalCatalog,
  UniversalProcessorDescriptor,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { MachineCapabilityProfile } from '../../machines/Machine';
import {
  cloneUniversalRoutingConfig,
  ProcessorRackSlotConfig,
  RoutingConnection,
  UniversalRoutingGraphConfig,
} from '../../routing/UniversalRoutingTypes';

export type FxDockTarget = 'ch-1' | 'ch-2' | 'ch-3' | 'ch-4' | 'master' | 'sends';

interface UniversalFxDockProps {
  routing: UniversalRoutingGraphConfig;
  machineProfile: MachineCapabilityProfile;
  selectedTarget: FxDockTarget;
  onSelectTarget: (target: FxDockTarget) => void;
  onChangeRouting: (next: UniversalRoutingGraphConfig) => void;
  onUpdateSlotParams: (
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ) => void;
  onUpdateConnectionParams: (
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: 'pre-insert' | 'post-insert';
      chainBypassed?: boolean;
    }
  ) => void;
  onUpdateReturnState: (
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ) => void;
  onOpenAdvancedMatrix: () => void;
}

const CATEGORY_ORDER: Array<{ key: UniversalProcessorDescriptor['category']; label: string }> = [
  { key: 'eq', label: 'Ecualizadores' },
  { key: 'filter', label: 'Filtros' },
  { key: 'dynamics', label: 'Dinámica (Comp / Lim / Gate / Exp)' },
  { key: 'saturation', label: 'Saturación / Overdrive / Distorsión / Fuzz' },
  { key: 'modulation', label: 'Modulación (Chorus / Flanger / Phaser / Tremolo)' },
  { key: 'time', label: 'Delay / Reverse Delay / Reverb / Reverse Reverb' },
  { key: 'spatial', label: 'Estéreo e Imagen Espacial' },
  { key: 'utility', label: 'Utilidad' },
];

const CHANNEL_INSERT_ORDER = [
  { loc: 'post-eq', short: 'Post-EQ (Mix)' },
  { loc: 'post-preamp', short: 'Post-Preamp (Access)' },
  { loc: 'pre-eq', short: 'Pre-EQ' },
  { loc: 'pre-fader', short: 'Pre-Fader' },
  { loc: 'post-fader', short: 'Post-Fader' },
  { loc: 'pre-record-bus', short: 'Pre-Bus Grabación' },
  { loc: 'pre-preamp', short: 'Pre-Preamp' },
  { loc: 'tape-playback', short: 'Tape Playback' },
] as const;

let dockUid = 1;
function nextDockId(prefix: string): string {
  dockUid += 1;
  return `${prefix}-${Date.now()}-${dockUid}`;
}

export const UniversalFxDock: React.FC<UniversalFxDockProps> = React.memo(({
  routing,
  machineProfile,
  selectedTarget,
  onSelectTarget,
  onChangeRouting,
  onUpdateSlotParams,
  onUpdateConnectionParams,
  onUpdateReturnState,
  onOpenAdvancedMatrix,
}) => {
  const [channelInsertLoc, setChannelInsertLoc] = useState<string>('post-eq');
  const [pendingProcType, setPendingProcType] = useState<UniversalProcessorType>('studio-compressor');
  const [returnAddProcMap, setReturnAddProcMap] = useState<Record<string, UniversalProcessorType>>({});

  const catalog = useMemo(() => getRegisteredUniversalCatalog(), []);
  const groupedCatalog = useMemo(() => {
    return CATEGORY_ORDER.map((cat) => ({
      ...cat,
      items: catalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
    })).filter((g) => g.items.length > 0);
  }, [catalog]);

  const cloneRouting = (): UniversalRoutingGraphConfig =>
    cloneUniversalRoutingConfig(routing);

  const activePointId = useMemo(() => {
    if (selectedTarget === 'master') return 'master:master-bus';
    if (selectedTarget === 'sends') return '';
    const chNum = Number(selectedTarget.split('-')[1] || '1');
    if (channelInsertLoc === 'tape-playback') {
      return `tape-${chNum}:tape-playback`;
    }
    return `ch-${chNum}:${channelInsertLoc}`;
  }, [selectedTarget, channelInsertLoc]);

  const activePointMeta = useMemo(
    () => machineProfile.insertionPoints.find((p) => p.id === activePointId),
    [machineProfile.insertionPoints, activePointId]
  );

  const activeInsertConn: RoutingConnection | undefined = useMemo(
    () => routing.connections.find((c) => c.type === 'insert' && c.sourceNodeId === activePointId),
    [routing.connections, activePointId]
  );

  const activeSlots: ProcessorRackSlotConfig[] = useMemo(() => {
    if (!activeInsertConn?.processorSlotIds) return [];
    return activeInsertConn.processorSlotIds
      .map((id) => routing.processorSlots.find((s) => s.id === id))
      .filter((s): s is ProcessorRackSlotConfig => Boolean(s))
      .filter((s) => s.processorType !== 'bypass' || activeInsertConn.processorSlotIds!.length > 1);
  }, [activeInsertConn, routing.processorSlots]);

  const countSlotsForChannel = (chNum: number): number => {
    let count = 0;
    for (const c of routing.connections) {
      if (
        c.type === 'insert' &&
        !c.chainBypassed &&
        (c.sourceNodeId.startsWith(`ch-${chNum}:`) || c.sourceNodeId === `tape-${chNum}:tape-playback`)
      ) {
        for (const sid of c.processorSlotIds ?? []) {
          const slot = routing.processorSlots.find((s) => s.id === sid);
          if (slot && !slot.bypassed && slot.processorType !== 'bypass') count++;
        }
      }
    }
    return count;
  };

  const masterSlotCount = useMemo(() => {
    const conn = routing.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
    );
    if (!conn || conn.chainBypassed) return 0;
    return (conn.processorSlotIds ?? []).filter((sid) => {
      const slot = routing.processorSlots.find((s) => s.id === sid);
      return slot && !slot.bypassed && slot.processorType !== 'bypass';
    }).length;
  }, [routing.connections, routing.processorSlots]);

  const ensureInsertConnection = (
    next: UniversalRoutingGraphConfig,
    pointId: string
  ): RoutingConnection => {
    let conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
    const pointMeta = machineProfile.insertionPoints.find((p) => p.id === pointId);
    if (!conn) {
      conn = {
        id: nextDockId(`conn-insert-${pointId}`),
        type: 'insert',
        sourceNodeId: pointId,
        destinationNodeId: pointId,
        signalType: 'insert-chain',
        channelFormat: pointMeta?.channelFormat ?? 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: pointMeta?.virtualExternal ?? true,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [],
      };
      next.connections.push(conn);
    }
    if (!conn.processorSlotIds) conn.processorSlotIds = [];
    return conn;
  };

  const handleAddProcessor = (pointId: string, procType: UniversalProcessorType) => {
    const next = cloneRouting();
    const desc = getProcessorDescriptor(procType);
    const slotId = nextDockId('slot');
    next.processorSlots.push({
      id: slotId,
      label: desc.name,
      processorType: procType,
      bypassed: false,
      params: getDefaultParamsForProcessor(procType),
    });
    const conn = ensureInsertConnection(next, pointId);
    // Replace single leftover bypass placeholder slot if present
    if (conn.processorSlotIds!.length === 1) {
      const onlySlot = next.processorSlots.find((s) => s.id === conn.processorSlotIds![0]);
      if (onlySlot && onlySlot.processorType === 'bypass') {
        onlySlot.processorType = procType;
        onlySlot.label = desc.name;
        onlySlot.bypassed = false;
        onlySlot.params = getDefaultParamsForProcessor(procType);
        next.processorSlots.pop();
        conn.enabled = true;
        onChangeRouting(next);
        return;
      }
    }
    conn.processorSlotIds!.push(slotId);
    conn.enabled = true;
    onChangeRouting(next);
  };

  const handleReorderSlot = (pointId: string, slotId: string, delta: -1 | 1) => {
    const next = cloneRouting();
    const conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
    const list = conn?.processorSlotIds;
    if (!list) return;
    const index = list.indexOf(slotId);
    const targetIdx = index + delta;
    if (index < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    const tmp = list[index];
    list[index] = list[targetIdx];
    list[targetIdx] = tmp;
    onChangeRouting(next);
  };

  const handleRemoveSlot = (pointId: string, slotId: string) => {
    const next = cloneRouting();
    const conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
    if (conn?.processorSlotIds) {
      conn.processorSlotIds = conn.processorSlotIds.filter((id) => id !== slotId);
    }
    const stillUsed =
      next.connections.some((c) => c.processorSlotIds?.includes(slotId)) ||
      next.buses.some((b) => b.insertSlotIds.includes(slotId)) ||
      next.returns.some((r) => r.insertSlotIds.includes(slotId));
    if (!stillUsed && !slotId.startsWith('slot-ch')) {
      next.processorSlots = next.processorSlots.filter((s) => s.id !== slotId);
    }
    onChangeRouting(next);
  };

  const handleChangeSlotType = (slotId: string, nextType: UniversalProcessorType) => {
    const next = cloneRouting();
    const slot = next.processorSlots.find((s) => s.id === slotId);
    if (!slot) return;
    const desc = getProcessorDescriptor(nextType);
    slot.processorType = nextType;
    slot.label = desc.name;
    slot.bypassed = false;
    slot.params = getDefaultParamsForProcessor(nextType);
    onChangeRouting(next);
  };

  const handleToggleChainBypass = (pointId: string) => {
    const next = cloneRouting();
    const conn = ensureInsertConnection(next, pointId);
    conn.chainBypassed = !conn.chainBypassed;
    onChangeRouting(next);
  };

  const fxBuses = useMemo(
    () => routing.buses.filter((b) => b.category === 'fx' || b.category === 'auxiliary'),
    [routing.buses]
  );

  const handleChannelSendChange = (chNum: number, busId: string, gain: number, preFader?: boolean) => {
    const srcId = `ch-${chNum}`;
    const existing = routing.connections.find(
      (c) => c.type === 'send' && c.sourceNodeId === srcId && c.destinationNodeId === busId
    );
    if (existing) {
      onUpdateConnectionParams(existing.id, {
        enabled: gain > 0.005,
        gain,
        ...(preFader !== undefined ? { preFader } : {}),
      });
      return;
    }
    const next = cloneRouting();
    next.connections.push({
      id: nextDockId(`conn-send-ch${chNum}-${busId}`),
      type: 'send',
      sourceNodeId: srcId,
      destinationNodeId: busId,
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'mono-to-stereo-pan',
      enabled: gain > 0.005,
      virtualExternal: true,
      params: {
        gain,
        pan: 0,
        preFader: preFader ?? false,
        insertTap: 'post-insert',
      },
    });
    onChangeRouting(next);
  };

  const handleAddProcessorToBusOrReturn = (
    kind: 'bus' | 'return',
    targetId: string,
    procType: UniversalProcessorType
  ) => {
    const next = cloneRouting();
    const desc = getProcessorDescriptor(procType);
    const slotId = nextDockId(`slot-${kind}`);
    next.processorSlots.push({
      id: slotId,
      label: desc.name,
      processorType: procType,
      bypassed: false,
      params: getDefaultParamsForProcessor(procType),
    });
    if (kind === 'bus') {
      next.buses.find((b) => b.id === targetId)?.insertSlotIds.push(slotId);
    } else {
      next.returns.find((r) => r.id === targetId)?.insertSlotIds.push(slotId);
    }
    onChangeRouting(next);
  };

  const handleRemoveFromBusOrReturn = (kind: 'bus' | 'return', targetId: string, slotId: string) => {
    const next = cloneRouting();
    if (kind === 'bus') {
      const bus = next.buses.find((b) => b.id === targetId);
      if (bus) bus.insertSlotIds = bus.insertSlotIds.filter((id) => id !== slotId);
    } else {
      const ret = next.returns.find((r) => r.id === targetId);
      if (ret) ret.insertSlotIds = ret.insertSlotIds.filter((id) => id !== slotId);
    }
    next.processorSlots = next.processorSlots.filter((s) => s.id !== slotId);
    onChangeRouting(next);
  };

  const renderSlotCard = (
    slot: ProcessorRackSlotConfig,
    idx: number,
    total: number,
    onUp?: () => void,
    onDown?: () => void,
    onDelete?: () => void
  ) => {
    const desc = getProcessorDescriptor(slot.processorType);
    return (
      <div
        key={slot.id}
        className={`rounded-[3px] border p-2.5 flex flex-col gap-2 transition-colors ${
          slot.bypassed
            ? 'bg-[#111318] border-white/8 opacity-75'
            : 'bg-[#15181f] border-white/15'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="text-[10px] font-mono tabular-nums text-stone-400 shrink-0">
              {String(idx + 1).padStart(2, '0')}
            </span>
            <select
              aria-label={`Tipo de procesador ranura ${idx + 1}`}
              value={slot.processorType}
              onChange={(e) => handleChangeSlotType(slot.id, e.target.value)}
              className="min-w-0 max-w-[240px] px-2 py-1 text-[11px] font-mono bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              {groupedCatalog.map((group) => (
                <optgroup key={group.key} label={group.label}>
                  {group.items.map((item) => (
                    <option key={item.type} value={item.type}>
                      {item.name}
                    </option>
                  ))}
                </optgroup>
              ))}
              <option value="bypass">Bypass (Directo)</option>
            </select>
            <span className="hidden xl:inline text-[10.5px] text-stone-400 truncate">
              {desc.description}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onUp && (
              <button
                type="button"
                aria-label="Mover procesador arriba"
                disabled={idx === 0}
                onClick={onUp}
                className="px-2 py-1 text-[10px] font-mono bg-[#222630] text-stone-200 border border-white/10 rounded-[2px] hover:bg-[#2c313e] disabled:opacity-30 cursor-pointer disabled:cursor-default"
              >
                ↑
              </button>
            )}
            {onDown && (
              <button
                type="button"
                aria-label="Mover procesador abajo"
                disabled={idx >= total - 1}
                onClick={onDown}
                className="px-2 py-1 text-[10px] font-mono bg-[#222630] text-stone-200 border border-white/10 rounded-[2px] hover:bg-[#2c313e] disabled:opacity-30 cursor-pointer disabled:cursor-default"
              >
                ↓
              </button>
            )}
            <button
              type="button"
              onClick={() => onUpdateSlotParams(slot.id, {}, !slot.bypassed)}
              className={`px-2 py-1 text-[10px] font-mono font-bold rounded-[2px] border cursor-pointer whitespace-nowrap ${
                slot.bypassed
                  ? 'bg-[#20242c] border-white/15 text-stone-400'
                  : 'bg-amber-500 border-amber-400 text-[#14161a]'
              }`}
            >
              {slot.bypassed ? 'BYP' : 'ON'}
            </button>
            {onDelete && (
              <button
                type="button"
                aria-label="Quitar procesador"
                onClick={onDelete}
                className="px-2 py-1 text-[10px] font-mono text-red-400 hover:text-red-300 bg-[#201618] border border-red-900/40 rounded-[2px] cursor-pointer"
              >
                ×
              </button>
            )}
          </div>
        </div>

        {desc.params.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-x-3 gap-y-2 pt-1.5 border-t border-white/8">
            {desc.params.map((spec) => {
              const rawVal = slot.params[spec.key] ?? spec.defaultValue;
              const formatted =
                spec.unit === '%'
                  ? `${Math.round(rawVal * 100)}%`
                  : spec.unit === 'Hz' && rawVal >= 1000
                  ? `${(rawVal / 1000).toFixed(2)}k`
                  : `${Number.isInteger(spec.step) ? rawVal.toFixed(0) : rawVal.toFixed(2)}${spec.unit ? ` ${spec.unit}` : ''}`;

              return (
                <label key={spec.key} className="flex flex-col gap-0.5 min-w-0">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-mono">
                    <span className="text-stone-400 truncate">{spec.label}</span>
                    <span className="text-amber-300 tabular-nums shrink-0">{formatted}</span>
                  </div>
                  <input
                    type="range"
                    aria-label={`${desc.name} ${spec.label}`}
                    min={spec.min}
                    max={spec.max}
                    step={spec.step}
                    value={rawVal}
                    onChange={(e) =>
                      onUpdateSlotParams(slot.id, {
                        [spec.key]: Number(e.target.value),
                      })
                    }
                    className="w-full h-1.5 accent-amber-500 cursor-pointer"
                  />
                </label>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const isChannelTarget =
    selectedTarget === 'ch-1' ||
    selectedTarget === 'ch-2' ||
    selectedTarget === 'ch-3' ||
    selectedTarget === 'ch-4';
  const activeChannelNumber = isChannelTarget ? Number(selectedTarget.split('-')[1]) : 1;

  return (
    <section
      aria-label="Rack Universal de Efectos y Envíos"
      className="machine-bridge border-t border-black/80 p-3 flex flex-col gap-3"
    >
      {/* Dock Header + Target Selector Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-display font-bold tracking-wider text-stone-200 whitespace-nowrap">
            MOTOR UNIVERSAL DE EFECTOS ({catalog.length - 1} PROCESADORES)
          </span>

          <div
            role="tablist"
            aria-label="Destino de cadena de efectos"
            className="flex flex-wrap items-center gap-1 bg-[#0e1014] p-0.5 rounded-[3px] border border-white/12"
          >
            {(['ch-1', 'ch-2', 'ch-3', 'ch-4'] as const).map((chKey, idx) => {
              const count = countSlotsForChannel(idx + 1);
              const active = selectedTarget === chKey;
              return (
                <button
                  key={chKey}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectTarget(chKey)}
                  className={`px-2.5 py-1 text-[10.5px] font-mono font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-amber-500 text-[#14161a]'
                      : 'text-stone-300 hover:text-white hover:bg-white/5'
                  }`}
                >
                  CH {idx + 1}
                  {count > 0 ? ` (${count})` : ''}
                </button>
              );
            })}

            <button
              type="button"
              role="tab"
              aria-selected={selectedTarget === 'master'}
              onClick={() => onSelectTarget('master')}
              className={`px-2.5 py-1 text-[10.5px] font-mono font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedTarget === 'master'
                  ? 'bg-amber-500 text-[#14161a]'
                  : 'text-stone-300 hover:text-white hover:bg-white/5'
              }`}
            >
              MASTER{masterSlotCount > 0 ? ` (${masterSlotCount})` : ''}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={selectedTarget === 'sends'}
              onClick={() => onSelectTarget('sends')}
              className={`px-2.5 py-1 text-[10.5px] font-mono font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedTarget === 'sends'
                  ? 'bg-amber-500 text-[#14161a]'
                  : 'text-stone-300 hover:text-white hover:bg-white/5'
              }`}
            >
              ENVÍOS / RETORNOS ({routing.returns.length})
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenAdvancedMatrix}
          className="px-3 py-1 text-[10.5px] font-mono font-semibold bg-[#20242c] text-stone-200 border border-white/15 rounded-[3px] hover:bg-[#2b303a] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Matriz y Buses Avanzados
        </button>
      </div>

      {/* Main Dock Content */}
      {selectedTarget === 'sends' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {/* FX Buses & Return Strip Controls */}
          <div className="flex flex-col gap-2">
            <div className="text-[10px] font-display font-bold tracking-wider text-stone-400">
              RETORNOS Y PROCESADORES COMPARTIDOS
            </div>
            {routing.returns.map((ret) => {
              const sourceBus = routing.buses.find((b) => b.id === ret.sourceBusId);
              const busSlots = (sourceBus?.insertSlotIds ?? [])
                .map((sid) => routing.processorSlots.find((s) => s.id === sid))
                .filter((s): s is ProcessorRackSlotConfig => Boolean(s));
              const retSlots = ret.insertSlotIds
                .map((sid) => routing.processorSlots.find((s) => s.id === sid))
                .filter((s): s is ProcessorRackSlotConfig => Boolean(s));
              const addProc = returnAddProcMap[ret.id] ?? 'studio-plate-reverb';

              return (
                <div
                  key={ret.id}
                  className="rounded-[3px] bg-[#13161b] border border-white/10 p-2.5 flex flex-col gap-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-mono">
                      <span className="font-bold text-stone-100">{ret.label}</span>
                      <span className="text-stone-500">·</span>
                      <span className="text-[10.5px] text-stone-400">
                        {sourceBus?.label ?? ret.sourceBusId}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onUpdateReturnState(ret.id, { mute: !ret.mute })}
                        className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded-[2px] border cursor-pointer ${
                          ret.mute
                            ? 'bg-red-700 border-red-500 text-white'
                            : 'bg-[#1e222a] border-white/10 text-stone-300'
                        }`}
                      >
                        MUTE
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateReturnState(ret.id, { solo: !ret.solo })}
                        className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded-[2px] border cursor-pointer ${
                          ret.solo
                            ? 'bg-amber-500 border-amber-400 text-[#14161a]'
                            : 'bg-[#1e222a] border-white/10 text-stone-300'
                        }`}
                      >
                        SOLO
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateReturnState(ret.id, { chainBypassed: !ret.chainBypassed })
                        }
                        className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded-[2px] border cursor-pointer ${
                          ret.chainBypassed
                            ? 'bg-[#252a34] border-white/15 text-stone-400'
                            : 'bg-emerald-700 border-emerald-500 text-white'
                        }`}
                      >
                        {ret.chainBypassed ? 'FX BYP' : 'FX ON'}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-[10px] font-mono">
                    <label className="flex flex-col gap-0.5">
                      <span className="flex justify-between text-stone-400">
                        <span>Nivel Retorno</span>
                        <span className="text-amber-300 tabular-nums">
                          {Math.round(ret.volume * 100)}%
                        </span>
                      </span>
                      <input
                        type="range"
                        aria-label={`Nivel retorno ${ret.label}`}
                        min={0}
                        max={1.4}
                        step={0.02}
                        value={ret.volume}
                        onChange={(e) =>
                          onUpdateReturnState(ret.id, { volume: Number(e.target.value) })
                        }
                        className="w-full h-1.5 accent-amber-500 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="flex justify-between text-stone-400">
                        <span>Panorama Retorno</span>
                        <span className="text-amber-300 tabular-nums">
                          {Math.abs(ret.pan) < 0.04
                            ? 'C'
                            : ret.pan < 0
                            ? `L${Math.round(-ret.pan * 10)}`
                            : `R${Math.round(ret.pan * 10)}`}
                        </span>
                      </span>
                      <input
                        type="range"
                        aria-label={`Panorama retorno ${ret.label}`}
                        min={-1}
                        max={1}
                        step={0.05}
                        value={ret.pan}
                        onChange={(e) =>
                          onUpdateReturnState(ret.id, { pan: Number(e.target.value) })
                        }
                        className="w-full h-1.5 accent-amber-500 cursor-pointer"
                      />
                    </label>
                  </div>

                  {/* FX Bus + Return processor slots */}
                  <div className="flex flex-col gap-1.5">
                    {busSlots.map((slot, idx) =>
                      renderSlotCard(
                        slot,
                        idx,
                        busSlots.length,
                        undefined,
                        undefined,
                        sourceBus
                          ? () => handleRemoveFromBusOrReturn('bus', sourceBus.id, slot.id)
                          : undefined
                      )
                    )}
                    {retSlots.map((slot, idx) =>
                      renderSlotCard(
                        slot,
                        idx,
                        retSlots.length,
                        undefined,
                        undefined,
                        () => handleRemoveFromBusOrReturn('return', ret.id, slot.id)
                      )
                    )}
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <select
                      aria-label={`Añadir procesador a ${ret.label}`}
                      value={addProc}
                      onChange={(e) =>
                        setReturnAddProcMap((prev) => ({
                          ...prev,
                          [ret.id]: e.target.value,
                        }))
                      }
                      className="flex-1 px-2 py-1 text-[10.5px] font-mono bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                    >
                      {groupedCatalog.map((group) => (
                        <optgroup key={group.key} label={group.label}>
                          {group.items.map((item) => (
                            <option key={item.type} value={item.type}>
                              {item.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        handleAddProcessorToBusOrReturn(
                          sourceBus ? 'bus' : 'return',
                          sourceBus ? sourceBus.id : ret.id,
                          addProc
                        )
                      }
                      className="px-2.5 py-1 text-[10px] font-mono font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      + Añadir a FX
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Per-Channel Send Levels to Shared FX Buses */}
          <div className="flex flex-col gap-2">
            <div className="text-[10px] font-display font-bold tracking-wider text-stone-400">
              MATRIZ DE ENVÍOS POR CANAL → BUSES DE EFECTOS
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {[1, 2, 3, 4].map((chNum) => (
                <div
                  key={chNum}
                  className="rounded-[3px] bg-[#13161b] border border-white/10 p-2.5 flex flex-col gap-2"
                >
                  <div className="text-[11px] font-display font-bold text-stone-200">
                    CANAL {chNum}
                  </div>
                  {fxBuses.map((bus) => {
                    const conn = routing.connections.find(
                      (c) =>
                        c.type === 'send' &&
                        c.sourceNodeId === `ch-${chNum}` &&
                        c.destinationNodeId === bus.id
                    );
                    const sendVal = conn?.enabled ? conn.params.gain : 0;
                    const isPre = Boolean(conn?.params.preFader);
                    return (
                      <div key={bus.id} className="flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                          <span className="text-stone-300 truncate">{bus.label}</span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                handleChannelSendChange(chNum, bus.id, sendVal, !isPre)
                              }
                              className={`px-1.5 py-0.5 text-[9px] rounded-[2px] border cursor-pointer ${
                                isPre
                                  ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                                  : 'bg-[#1c2028] border-white/10 text-stone-400'
                              }`}
                            >
                              {isPre ? 'PRE' : 'POST'}
                            </button>
                            <span className="text-amber-300 tabular-nums w-8 text-right">
                              {Math.round(sendVal * 100)}%
                            </span>
                          </div>
                        </div>
                        <input
                          type="range"
                          aria-label={`Envío CH ${chNum} a ${bus.label}`}
                          min={0}
                          max={1.2}
                          step={0.02}
                          value={sendVal}
                          onChange={(e) =>
                            handleChannelSendChange(chNum, bus.id, Number(e.target.value))
                          }
                          className="w-full h-1.5 accent-amber-500 cursor-pointer"
                        />
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div
          className={`grid gap-3 ${
            isChannelTarget ? 'grid-cols-1 xl:grid-cols-[1fr_270px]' : 'grid-cols-1'
          }`}
        >
          {/* Ordered Serial Insert Chain */}
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-[#12151a] p-2 rounded-[3px] border border-white/10">
              <div className="flex flex-wrap items-center gap-2">
                {isChannelTarget ? (
                  <label className="flex items-center gap-1.5 text-[10.5px] font-mono text-stone-300">
                    <span>Punto de inserción:</span>
                    <select
                      aria-label="Punto de inserción del canal"
                      value={channelInsertLoc}
                      onChange={(e) => setChannelInsertLoc(e.target.value)}
                      className="px-2 py-1 text-[11px] font-mono bg-[#0b0d11] text-amber-200 border border-white/15 rounded-[2px] cursor-pointer"
                    >
                      {CHANNEL_INSERT_ORDER.map((item) => (
                        <option key={item.loc} value={item.loc}>
                          {item.short}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="text-[11px] font-mono font-bold text-amber-200">
                    BUS MASTER L/R · CADENA ESTÉREO
                  </span>
                )}
                {activePointMeta && (
                  <span className="text-[10px] font-mono text-stone-400">
                    {activePointMeta.physicalHardwareJack ? 'Hardware Jack' : 'Patch Universal'}
                    {' · '}
                    {activePointMeta.channelFormat.toUpperCase()}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleToggleChainBypass(activePointId)}
                  className={`px-2 py-1 text-[10px] font-mono font-bold rounded-[2px] border cursor-pointer whitespace-nowrap ${
                    activeInsertConn?.chainBypassed
                      ? 'bg-[#262a33] border-white/15 text-stone-400'
                      : 'bg-emerald-700/80 border-emerald-500/70 text-white'
                  }`}
                >
                  {activeInsertConn?.chainBypassed ? 'CADENA EN BYPASS' : 'CADENA ACTIVA'}
                </button>

                <select
                  aria-label="Seleccionar procesador para añadir"
                  value={pendingProcType}
                  onChange={(e) => setPendingProcType(e.target.value)}
                  className="max-w-[230px] px-2 py-1 text-[11px] font-mono bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px] cursor-pointer"
                >
                  {groupedCatalog.map((group) => (
                    <optgroup key={group.key} label={group.label}>
                      {group.items.map((item) => (
                        <option key={item.type} value={item.type}>
                          {item.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => handleAddProcessor(activePointId, pendingProcType)}
                  className="px-2.5 py-1 text-[10.5px] font-mono font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  + Añadir Procesador
                </button>
              </div>
            </div>

            {activeSlots.length === 0 ? (
              <div className="rounded-[3px] border border-dashed border-white/15 bg-[#101217] p-4 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-stone-400">
                  Sin procesadores insertados en{' '}
                  <strong className="text-stone-200">{activePointMeta?.label ?? activePointId}</strong>.
                  Añade EQ, compresores, puertas, overdrive, fuzz, delays o reverbs desde el selector.
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleAddProcessor(activePointId, 'studio-compressor')}
                    className="px-2.5 py-1 text-[10.5px] font-mono bg-[#1f242d] text-stone-200 border border-white/15 rounded-[2px] hover:bg-[#2a303c] cursor-pointer"
                  >
                    + Compresor VCA
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddProcessor(activePointId, 'console-3band-eq')}
                    className="px-2.5 py-1 text-[10.5px] font-mono bg-[#1f242d] text-stone-200 border border-white/15 rounded-[2px] hover:bg-[#2a303c] cursor-pointer"
                  >
                    + EQ 3 Bandas
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddProcessor(activePointId, 'studio-plate-reverb')}
                    className="px-2.5 py-1 text-[10.5px] font-mono bg-[#1f242d] text-stone-200 border border-white/15 rounded-[2px] hover:bg-[#2a303c] cursor-pointer"
                  >
                    + Reverb Placa
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {activeSlots.map((slot, idx) =>
                  renderSlotCard(
                    slot,
                    idx,
                    activeSlots.length,
                    () => handleReorderSlot(activePointId, slot.id, -1),
                    () => handleReorderSlot(activePointId, slot.id, 1),
                    () => handleRemoveSlot(activePointId, slot.id)
                  )
                )}
              </div>
            )}
          </div>

          {/* Right Strip for Channel: Direct FX Bus Sends */}
          {isChannelTarget && (
            <div className="rounded-[3px] bg-[#12151a] border border-white/10 p-2.5 flex flex-col gap-2.5 justify-between">
              <div className="flex flex-col gap-2">
                <div className="text-[10px] font-display font-bold tracking-wider text-stone-300 border-b border-white/10 pb-1">
                  ENVÍOS FX · CANAL {activeChannelNumber}
                </div>
                {fxBuses.map((bus) => {
                  const conn = routing.connections.find(
                    (c) =>
                      c.type === 'send' &&
                      c.sourceNodeId === `ch-${activeChannelNumber}` &&
                      c.destinationNodeId === bus.id
                  );
                  const sendVal = conn?.enabled ? conn.params.gain : 0;
                  const isPre = Boolean(conn?.params.preFader);
                  return (
                    <div key={bus.id} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-1 text-[10px] font-mono">
                        <span className="text-stone-300 truncate">{bus.label}</span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              handleChannelSendChange(activeChannelNumber, bus.id, sendVal, !isPre)
                            }
                            className={`px-1.5 py-0.5 text-[9px] rounded-[2px] border cursor-pointer ${
                              isPre
                                ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                                : 'bg-[#1c2028] border-white/10 text-stone-400'
                            }`}
                          >
                            {isPre ? 'PRE' : 'POST'}
                          </button>
                          <span className="text-amber-300 tabular-nums w-8 text-right">
                            {Math.round(sendVal * 100)}%
                          </span>
                        </div>
                      </div>
                      <input
                        type="range"
                        aria-label={`Envío CH ${activeChannelNumber} a ${bus.label}`}
                        min={0}
                        max={1.2}
                        step={0.02}
                        value={sendVal}
                        onChange={(e) =>
                          handleChannelSendChange(
                            activeChannelNumber,
                            bus.id,
                            Number(e.target.value)
                          )
                        }
                        className="w-full h-1.5 accent-amber-500 cursor-pointer"
                      />
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => onSelectTarget('sends')}
                className="w-full py-1.5 text-[10px] font-mono font-semibold bg-[#1d2129] text-stone-200 border border-white/10 rounded-[2px] hover:bg-[#272c37] cursor-pointer"
              >
                Abrir Retornos y Matriz FX
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
});
