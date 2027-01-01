import { WINDOWS_UPDATE_POLICY_TYPES } from './windows-update-policy';

export type CombinePolicy = Record<string, unknown> & {
  name: string;
  settings: Array<{ settingInstance: unknown }>;
};

export type CombinePolicyFile = {
  baseline: string;
  version: string;
  directory: string;
  file: string;
  policy: CombinePolicy;
};

export type SettingCandidate = {
  key: string;
  baseline: string;
  version: string;
  policyName: string;
  policyArea: string;
  file: string;
  settingIndex: number;
  settingDefinitionId: string;
  settingInstance: unknown;
};

export type SettingConflict = {
  key: string;
  rows: SettingConflictRow[];
  settingIds: string[];
  candidates: SettingCandidate[];
  identical: boolean;
};

export type SettingConflictRow = {
  id: string;
  key: string;
  entryLabel?: string;
  ancestors: string[];
  depth: number;
  instances: Array<unknown | null>;
  matchingValues: boolean[];
  repeated: boolean;
  identical: boolean;
  structural: boolean;
  needsChoice: boolean;
};

export type SettingDisplayInfo = {
  displayName: string;
  options: Record<string, string>;
};

export type CombinedPolicyGroup = {
  name: string;
  file: string;
  sources: CombinePolicyFile[];
};

type SettingNode = { id: string; depth: number; instance: Record<string, unknown>; key?: string; entryLabel?: string; ancestors?: string[] };
type CandidateNode = { key: string; instance: Record<string, unknown> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function policyAreaFor(policy: CombinePolicy): string {
  const template = policy.templateReference;
  if (isRecord(template) && typeof template.templateDisplayName === 'string' && template.templateDisplayName.trim()) {
    return template.templateDisplayName.trim();
  }
  return policy.name
    .replace(/^MS - Win - [DU] - /i, '')
    .replace(/^(?:Defender|W365(?: Agents)?) - /i, '')
    .replace(/ - (?:Version )?(?:\d{1,4}H[12]|\d{1,4}|November \d{4})$/i, '')
    .trim() || policy.name;
}

function policyMetadataKey(policy: CombinePolicy): string {
  const { name: _name, description: _description, settings: _settings, ...metadata } = policy;
  return JSON.stringify(Object.entries(metadata).sort(([a], [b]) => a.localeCompare(b)));
}

function policyScope(policy: CombinePolicy): string | undefined {
  return /^MS - Win - ([DU]) - /i.exec(policy.name)?.[1]?.toUpperCase();
}

export function planCombinedPolicies(sources: CombinePolicyFile[], prefix = ''): CombinedPolicyGroup[] {
  const groups = new Map<string, { area: string; scope: string; sources: CombinePolicyFile[] }>();
  for (const source of sources) {
    const scope = policyScope(source.policy);
    const area = policyAreaFor(source.policy);
    const metadataKey = policyMetadataKey(source.policy);
    const key = scope
      ? JSON.stringify([area.toLowerCase(), scope, metadataKey])
      : JSON.stringify([source.directory, source.file]);
    const group = groups.get(key);
    if (group) group.sources.push(source);
    else groups.set(key, { area, scope: scope === 'D' ? 'Device' : scope === 'U' ? 'User' : 'Unspecified scope', sources: [source] });
  }

  const usedNames = new Set<string>();
  return [...groups.values()]
    .sort((a, b) => a.scope.localeCompare(b.scope) || a.area.localeCompare(b.area))
    .map((group) => {
      const base = [prefix.trim(), group.scope, group.area].filter(Boolean).join(' - ').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim();
      let name = base;
      for (let suffix = 2; usedNames.has(name.toLowerCase()); suffix++) name = `${base} (${suffix})`;
      usedNames.add(name.toLowerCase());
      return { name, file: `${name}.json`, sources: group.sources };
    });
}

export function buildCombinedPolicies(plan: CombinedPolicyGroup[], resolved: CombinePolicyFile[]): Array<CombinedPolicyGroup & { policy: CombinePolicy }> {
  const bySource = new Map(resolved.map((source) => [`${source.directory}/${source.file}`, source]));
  return plan.flatMap((group) => {
    const members = group.sources.map((source) => {
      const found = bySource.get(`${source.directory}/${source.file}`);
      if (!found) throw new Error(`Missing resolved policy: ${source.file}`);
      return found;
    });
    const settings = members.flatMap((member) => member.policy.settings);
    if (!settings.length) return [];
    const descriptions = [...new Set(members.flatMap((member) =>
      typeof member.policy.description === 'string' && member.policy.description ? [member.policy.description] : []
    ))];
    return [{
      ...group,
      policy: { ...members[0].policy, name: group.name, description: descriptions.join('\n'), settings },
    }];
  });
}

function collectNodes(value: unknown, depth = 0, output: SettingNode[] = []): SettingNode[] {
  if (Array.isArray(value)) {
    for (const child of value) collectNodes(child, depth, output);
    return output;
  }
  if (!isRecord(value)) return output;

  const id = value.settingDefinitionId;
  const setting = typeof id === 'string';
  const nextDepth = setting ? depth + 1 : depth;
  if (setting) output.push({ id, depth, instance: value });
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'settingDefinitionId' && !key.endsWith('TemplateReference')) {
      collectNodes(child, nextDepth, output);
    }
  }
  return output;
}

function signature(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(signature).join(',')}]`;
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .filter(([key]) => !key.endsWith('TemplateReference'))
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${signature(child)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function ownValueSignature(instance: Record<string, unknown>): string {
  const type = String(instance['@odata.type'] ?? '');
  if (type.endsWith('GroupSettingInstance') || type.endsWith('GroupSettingCollectionInstance')) {
    return `container:${type}`;
  }
  if (type.endsWith('SimpleSettingInstance')) return signature(instance.simpleSettingValue);
  if (type.endsWith('SimpleSettingCollectionInstance')) return signature(instance.simpleSettingCollectionValue);
  if (type.endsWith('ChoiceSettingInstance')) {
    const value = isRecord(instance.choiceSettingValue) ? instance.choiceSettingValue.value : undefined;
    return signature({ type, value });
  }
  if (type.endsWith('ChoiceSettingCollectionInstance')) {
    const values = Array.isArray(instance.choiceSettingCollectionValue)
      ? instance.choiceSettingCollectionValue.map((item) => isRecord(item) ? item.value : undefined)
      : [];
    return signature({ type, values: [...values].sort((a, b) => signature(a).localeCompare(signature(b))) });
  }
  return signature(instance);
}

function isStructural(instance: Record<string, unknown>): boolean {
  const type = String(instance['@odata.type'] ?? '');
  return type.endsWith('GroupSettingInstance') || type.endsWith('GroupSettingCollectionInstance');
}

function keyedGroups(instance: Record<string, unknown>): Map<string, Record<string, unknown>> | null {
  const groups = instance.groupSettingCollectionValue;
  if (!Array.isArray(groups) || !groups.length) return null;
  const result = new Map<string, Record<string, unknown>>();
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.children)) return null;
    const keys = group.children.filter((child) =>
      isRecord(child) && typeof child.settingDefinitionId === 'string' &&
      child.settingDefinitionId.endsWith('_key') && isRecord(child.simpleSettingValue) &&
      typeof child.simpleSettingValue.value === 'string'
    );
    if (keys.length !== 1 || !isRecord(keys[0]) || !isRecord(keys[0].simpleSettingValue)) return null;
    const key = keys[0].simpleSettingValue.value;
    if (typeof key !== 'string') return null;
    if (result.has(key)) throw new Error(`Duplicate entry "${key}" in ${idOf(instance)}.`);
    result.set(key, group);
  }
  return result;
}

function entryKey(id: string, key: string): string {
  return JSON.stringify([id, key]);
}

function nodesFor(candidate: SettingCandidate, allowUnkeyedGroups = false): Map<string, SettingNode> {
  const nodes = new Map<string, SettingNode>();
  function visit(value: unknown, depth: number, ancestors: string[]) {
    if (Array.isArray(value)) {
      value.forEach((child) => visit(child, depth, ancestors));
      return;
    }
    if (!isRecord(value)) return;
    const id = typeof value.settingDefinitionId === 'string' ? value.settingDefinitionId : null;
    if (id && !nodes.has(id)) nodes.set(id, { id, depth, instance: value, ancestors });
    if (id && String(value['@odata.type'] ?? '').endsWith('GroupSettingCollectionInstance')) {
      const groups = keyedGroups(value);
      if (groups) {
        for (const [label, group] of groups) {
          const key = entryKey(id, label);
          nodes.set(key, { id, key, entryLabel: label, depth: depth + 1, instance: group, ancestors: [...ancestors, id] });
        }
        return;
      }
      if (Array.isArray(value.groupSettingCollectionValue) && value.groupSettingCollectionValue.length > 1) {
        if (allowUnkeyedGroups) {
          value.groupSettingCollectionValue.forEach((group, index) => {
            if (!isRecord(group)) throw new Error(`Invalid entry in ${id}.`);
            const label = `Entry ${index + 1}`;
            const key = entryKey(id, label);
            nodes.set(key, { id, key, entryLabel: label, depth: depth + 1, instance: group, ancestors: [...ancestors, id] });
          });
          return;
        }
        throw new Error(`Cannot safely compare multiple unkeyed entries in ${id}.`);
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'settingDefinitionId' && !key.endsWith('TemplateReference')) visit(child, id ? depth + 1 : depth, id ? [...ancestors, id] : ancestors);
    }
  }
  visit(candidate.settingInstance, 0, []);
  return nodes;
}

function buildRows(candidates: SettingCandidate[]): SettingConflictRow[] {
  const candidateNodes = candidates.map((candidate) => nodesFor(candidate, candidates.length === 1));
  const ids = new Map<string, number>();
  const order: string[] = [];
  candidateNodes.forEach((nodes) => {
    for (const id of nodes.keys()) {
      if (!ids.has(id)) order.push(id);
      ids.set(id, (ids.get(id) ?? 0) + 1);
    }
  });

  return order.map((key) => {
    const matching = candidateNodes
      .map((nodes) => nodes.get(key)?.instance)
      .filter((instance): instance is Record<string, unknown> => !!instance);
    const node = candidateNodes.find((nodes) => nodes.has(key))!.get(key)!;
    const repeated = matching.length > 1;
    const structural = matching.every(isStructural);
    if (repeated && structural && matching.some((instance) => Array.isArray(instance.groupSettingCollectionValue))) {
      const formats = new Set(matching.flatMap((instance) =>
        Array.isArray(instance.groupSettingCollectionValue) && instance.groupSettingCollectionValue.length
          ? [!!keyedGroups(instance)] : []
      ));
      if (formats.size > 1) throw new Error(`Cannot safely match entries in ${node.id}.`);
    }
    const identical = repeated && matching.every((instance) => ownValueSignature(instance) === ownValueSignature(matching[0]));
    const instances = candidateNodes.map((nodes) => nodes.get(key)?.instance ?? null);
    const signatures = instances.map((instance) => instance && !isStructural(instance) ? ownValueSignature(instance) : null);
    return {
      id: node.id,
      key,
      entryLabel: node.entryLabel,
      ancestors: node.ancestors ?? [],
      depth: Math.min(...candidateNodes.flatMap((nodes) => nodes.has(key) ? [nodes.get(key)!.depth] : [])),
      instances,
      matchingValues: signatures.map((value) => value !== null && signatures.filter((other) => other === value).length > 1),
      repeated,
      identical,
      structural,
      needsChoice: repeated && !structural && !identical,
    };
  });
}

export function settingResolutionKey(conflict: SettingConflict, id: string): string {
  return `${conflict.key}:${id}`;
}

export function settingConflictOwner(
  conflict: SettingConflict,
  resolutions: Record<string, string>,
): SettingCandidate | null {
  const rootId = conflict.candidates[0]?.settingDefinitionId;
  if (!rootId || conflict.candidates.some((candidate) => candidate.settingDefinitionId !== rootId)) return null;

  const rootRow = conflict.rows.find((row) => row.id === rootId);
  if (!rootRow?.needsChoice) return conflict.candidates[0] ?? null;

  const selectedKey = resolutions[settingResolutionKey(conflict, rootId)];
  return conflict.candidates.find((candidate) => candidate.key === selectedKey) ?? null;
}

export function settingConflictValueSource(
  conflict: SettingConflict,
  row: SettingConflictRow,
  resolutions: Record<string, string>,
): SettingCandidate | null {
  const selectedKey = row.needsChoice ? resolutions[settingResolutionKey(conflict, row.key)] : undefined;
  if (row.needsChoice && !selectedKey) return null;

  const index = selectedKey
    ? conflict.candidates.findIndex((candidate, candidateIndex) =>
        candidate.key === selectedKey && row.instances[candidateIndex] !== null
      )
    : row.instances.findIndex((instance) => instance !== null);
  return index < 0 ? null : conflict.candidates[index] ?? null;
}

export function settingDisplayName(id: string, definitions: Record<string, SettingDisplayInfo>): string {
  return definitions[id]?.displayName || id;
}

export function settingValueText(instance: unknown, definitions: Record<string, SettingDisplayInfo>): string {
  if (!isRecord(instance)) return '—';
  if (Array.isArray(instance.children)) {
    return instance.children.filter(isRecord)
      .map((child) => `${settingDisplayName(idOf(child), definitions)}: ${settingValueText(child, definitions)}`)
      .join('\n');
  }
  const id = typeof instance.settingDefinitionId === 'string' ? instance.settingDefinitionId : '';
  const type = String(instance['@odata.type'] ?? '');
  const optionName = (value: unknown) => {
    if (typeof value !== 'string') return String(value ?? '');
    const label = definitions[id]?.options[value];
    if (label) return label;
    return value.startsWith(`${id}_`) ? value.slice(id.length + 1) : value;
  };
  if (type.endsWith('SimpleSettingInstance')) {
    const value = isRecord(instance.simpleSettingValue) ? instance.simpleSettingValue.value : undefined;
    return value === undefined ? '—' : String(value);
  }
  if (type.endsWith('SimpleSettingCollectionInstance')) {
    const values = Array.isArray(instance.simpleSettingCollectionValue)
      ? instance.simpleSettingCollectionValue.map((value) => isRecord(value) ? value.value : undefined)
      : [];
    return values.length ? values.map(String).join(', ') : '(empty)';
  }
  if (type.endsWith('ChoiceSettingInstance')) {
    const value = isRecord(instance.choiceSettingValue) ? instance.choiceSettingValue.value : undefined;
    return value === undefined ? '—' : optionName(value);
  }
  if (type.endsWith('ChoiceSettingCollectionInstance')) {
    const values = Array.isArray(instance.choiceSettingCollectionValue)
      ? instance.choiceSettingCollectionValue.map((value) => isRecord(value) ? value.value : undefined)
      : [];
    return values.length ? values.map(optionName).join(', ') : '(empty)';
  }
  if (type.endsWith('GroupSettingCollectionInstance')) {
    const groups = Array.isArray(instance.groupSettingCollectionValue) ? instance.groupSettingCollectionValue.length : 0;
    return groups ? `${groups} setting group${groups === 1 ? '' : 's'}` : '(empty)';
  }
  return 'Group of settings';
}

function idOf(instance: Record<string, unknown>): string {
  if (typeof instance.settingDefinitionId !== 'string') throw new Error('Setting definition ID is missing.');
  return instance.settingDefinitionId;
}

function choiceValue(instance: Record<string, unknown>): unknown {
  if (isRecord(instance.choiceSettingValue)) return instance.choiceSettingValue.value;
  return undefined;
}

function choiceCollection(instance: Record<string, unknown>): unknown[] {
  return Array.isArray(instance.choiceSettingCollectionValue) ? instance.choiceSettingCollectionValue : [];
}

function childrenFrom(instance: Record<string, unknown>): unknown[] {
  const type = String(instance['@odata.type'] ?? '');
  if (type.endsWith('ChoiceSettingInstance')) {
    const value = instance.choiceSettingValue;
    return isRecord(value) && Array.isArray(value.children) ? value.children : [];
  }
  if (type.endsWith('GroupSettingInstance')) {
    const value = instance.groupSettingValue;
    return isRecord(value) && Array.isArray(value.children) ? value.children : [];
  }
  return [];
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function mergeNodeList(
  nodes: CandidateNode[],
  choices: Map<string, string>,
): Record<string, unknown>[] {
  const byId = new Map<string, CandidateNode[]>();
  for (const node of nodes) {
    const id = idOf(node.instance);
    byId.set(id, [...(byId.get(id) ?? []), node]);
  }
  return [...byId.values()].map((group) => mergeNode(group, choices));
}

function mergeNode(nodes: CandidateNode[], choices: Map<string, string>): Record<string, unknown> {
  const id = idOf(nodes[0].instance);
  const selectedKey = choices.get(id);
  const chosen = selectedKey ? nodes.find((node) => node.key === selectedKey) : nodes[0];
  if (!chosen) throw new Error(`The selected value for ${id} is not compatible with its parent setting.`);

  const type = String(chosen.instance['@odata.type'] ?? '');
  const output = cloneRecord(chosen.instance);
  if (type.endsWith('GroupSettingInstance')) {
    const base = isRecord(output.groupSettingValue) ? output.groupSettingValue : {};
    const childNodes = nodes.flatMap((node) => childrenFrom(node.instance).map((instance) => ({
      key: node.key,
      instance: isRecord(instance) ? instance : {},
    })));
    output.groupSettingValue = { ...base, children: mergeNodeList(childNodes, choices) };
  } else if (type.endsWith('GroupSettingCollectionInstance')) {
    const chosenGroups = Array.isArray(output.groupSettingCollectionValue) ? output.groupSettingCollectionValue : [];
    const keyed = nodes.map((node) => keyedGroups(node.instance));
    if (keyed.some(Boolean)) {
      if (keyed.some((groups, index) => {
        const values = nodes[index].instance.groupSettingCollectionValue;
        return !groups && Array.isArray(values) && values.length > 0;
      })) {
        throw new Error(`Cannot safely match entries in ${id}.`);
      }
      const entries = new Map<string, Array<{ key: string; group: Record<string, unknown> }>>();
      nodes.forEach((node, index) => {
        for (const [label, group] of keyed[index] ?? []) {
          entries.set(label, [...(entries.get(label) ?? []), { key: node.key, group }]);
        }
      });
      output.groupSettingCollectionValue = [...entries].map(([label, matches]) => {
        const selected = choices.get(entryKey(id, label));
        const entry = selected ? matches.find((match) => match.key === selected) : matches[0];
        if (!entry) throw new Error(`The selected entry for ${label} is not compatible with its parent setting.`);
        return cloneRecord(entry.group);
      });
      return output;
    }
    output.groupSettingCollectionValue = chosenGroups.map((group, index) => {
      const base = isRecord(group) ? group : {};
      const childNodes = nodes.flatMap((node) => {
        const groups = Array.isArray(node.instance.groupSettingCollectionValue)
          ? node.instance.groupSettingCollectionValue
          : [];
        const children = groups[index];
        return isRecord(children) && Array.isArray(children.children)
          ? children.children.filter(isRecord).map((instance) => ({ key: node.key, instance }))
          : [];
      });
      return { ...base, children: mergeNodeList(childNodes, choices) };
    });
  } else if (type.endsWith('ChoiceSettingInstance')) {
    const chosenValue = choiceValue(chosen.instance);
    const compatible = nodes.filter((node) => signature(choiceValue(node.instance)) === signature(chosenValue));
    const base = isRecord(output.choiceSettingValue) ? output.choiceSettingValue : {};
    const childNodes = compatible.flatMap((node) => childrenFrom(node.instance).map((instance) => ({
      key: node.key,
      instance: isRecord(instance) ? instance : {},
    })));
    output.choiceSettingValue = { ...base, children: mergeNodeList(childNodes, choices) };
  } else if (type.endsWith('ChoiceSettingCollectionInstance')) {
    const chosenValues = choiceCollection(output);
    output.choiceSettingCollectionValue = chosenValues.map((value) => {
      const base = isRecord(value) ? value : {};
      const baseSig = signature(base.value);
      const matchFor = (node: CandidateNode) =>
        choiceCollection(node.instance).find((item) => isRecord(item) && signature(item.value) === baseSig);
      const childNodes = nodes.flatMap((node) => {
        const candidateValue = matchFor(node);
        return isRecord(candidateValue) && Array.isArray(candidateValue.children)
          ? candidateValue.children.filter(isRecord).map((instance) => ({ key: node.key, instance }))
          : [];
      });
      return { ...base, children: mergeNodeList(childNodes, choices) };
    });
  }
  return output;
}

/** Collect every setting definition ID nested anywhere inside a policy value tree. */
export function collectSettingIds(
  value: unknown,
  ids: Set<string>,
  keys: readonly string[] = ['settingDefinitionId'],
): Set<string> {
  if (Array.isArray(value)) {
    for (const child of value) collectSettingIds(child, ids, keys);
    return ids;
  }
  if (!isRecord(value)) return ids;
  for (const [key, child] of Object.entries(value)) {
    if (keys.includes(key) && typeof child === 'string') ids.add(child);
    else collectSettingIds(child, ids, keys);
  }
  return ids;
}

export function findSettingGroups(sources: CombinePolicyFile[]): SettingConflict[] {
  const candidates: Array<SettingCandidate & { ids: Set<string>; signature: string }> = [];
  for (const source of sources) {
    for (const [index, { settingInstance }] of source.policy.settings.entries()) {
      if (!isRecord(settingInstance)) throw new Error(`Invalid setting in ${source.file}`);
      const nodes = collectNodes(settingInstance);
      const ids = new Set(nodes.map((node) => node.id));
      const rootId = idOf(settingInstance);
      candidates.push({
        key: `${source.directory}/${source.file}:${index}`,
        baseline: source.baseline,
        version: source.version,
        policyName: source.policy.name,
        policyArea: policyAreaFor(source.policy),
        file: source.file,
        settingIndex: index,
        settingDefinitionId: rootId,
        settingInstance,
        ids,
        signature: signature(settingInstance),
      });
    }
  }

  const parents = candidates.map((_, index) => index);
  const find = (index: number): number => {
    if (parents[index] !== index) parents[index] = find(parents[index]);
    return parents[index];
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parents[rootB] = rootA;
  };
  const ownersById = new Map<string, number[]>();
  candidates.forEach((candidate, index) => {
    for (const id of candidate.ids) {
      const owners = ownersById.get(id) ?? [];
      for (const owner of owners) {
        if (candidates[owner].baseline !== candidate.baseline) union(index, owner);
      }
      ownersById.set(id, [...owners, index]);
    }
  });

  const groups = new Map<number, typeof candidates>();
  candidates.forEach((candidate, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), candidate]);
  });

  return [...groups.values()]
    .map((group) => {
      const counts = new Map<string, number>();
      for (const candidate of group) {
        for (const id of candidate.ids) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const settingIds = [...counts].filter(([, count]) => count > 1).map(([id]) => id).sort();
      const publicCandidates = group.map(({ ids: _ids, signature: _signature, ...candidate }) => candidate);
      return {
        key: publicCandidates.map((candidate) => candidate.key).sort().join('|'),
        settingIds,
        candidates: publicCandidates,
        rows: buildRows(publicCandidates),
        identical: group.every((candidate) => candidate.signature === group[0].signature),
      };
    });
}

export function analyzePolicyPacks(sources: CombinePolicyFile[]) {
  for (const { policy, file } of sources) {
    const type = policy['@odata.type'];
    if (policy.windowsUpdatePolicy || (typeof type === 'string' && Object.hasOwn(WINDOWS_UPDATE_POLICY_TYPES, type))) {
      throw new Error(`${file} is a Windows update Graph policy. Manage it separately from Settings Catalog policies.`);
    }
  }
  const groups = findSettingGroups(sources);
  const conflicts = groups.filter((group) => group.candidates.length > 1);
  const blockers = mergeBlockers(sources, conflicts);
  type Item = { conflict: SettingConflict; row: SettingConflictRow };
  const matching: Item[] = [];
  const conflicting: Item[] = [];
  const unique: Item[] = [];
  for (const conflict of groups) {
    for (const row of conflict.rows) {
      if (row.structural) continue;
      const bucket = row.needsChoice ? conflicting : row.repeated ? matching : unique;
      bucket.push({ conflict, row });
    }
  }
  const totals = {
    overlaps: matching.length + conflicting.length,
    matching: matching.length,
    conflicts: conflicting.length,
    unique: unique.length,
  };
  return { sources, groups, conflicts, blockers, matching, conflicting, unique, totals };
}

export function findSettingConflicts(sources: CombinePolicyFile[]): SettingConflict[] {
  return findSettingGroups(sources).filter((group) => group.candidates.length > 1);
}

/** Why these packs can never be merged, whatever values are chosen: one message per clashing set of policies. */
export function mergeBlockers(sources: CombinePolicyFile[], conflicts: SettingConflict[]): string[] {
  const blockers = new Set<string>();
  for (const conflict of conflicts) {
    const policies = [...new Set(conflict.candidates.map((candidate) => `"${candidate.policyName}" (${candidate.baseline} ${candidate.version})`))].join(' and ');
    if (new Set(conflict.candidates.map((candidate) => candidate.settingDefinitionId)).size !== 1) {
      blockers.add(`${policies} contain the same child setting under different parent settings, so they cannot be merged safely.`);
      continue;
    }
    const metadata = new Set(conflict.candidates.map((candidate) => {
      const source = sources.find((item) => item.directory === candidate.key.split('/')[0] && item.file === candidate.file);
      if (!source) throw new Error(`Missing source policy for ${candidate.policyName}.`);
      return JSON.stringify([policyScope(source.policy), policyMetadataKey(source.policy)]);
    }));
    if (metadata.size > 1) {
      blockers.add(`${policies} contain the same settings with different scope, platform, technology or template metadata, so they cannot be merged safely.`);
    }
  }
  return [...blockers];
}

export function resolveSettingConflicts(
  sources: CombinePolicyFile[],
  conflicts: SettingConflict[],
  resolutions: Record<string, string>,
): { sources: CombinePolicyFile[]; unresolved: SettingConflict[] } {
  const replacements = new Map<string, { owner: boolean; settingInstance: Record<string, unknown> }>();
  const unresolved: SettingConflict[] = [];

  for (const conflict of conflicts) {
    const rows = conflict.rows;
    const choices = new Map<string, string>();
    let hasUnresolved = false;
    for (const row of rows.filter((item) => item.repeated)) {
      const matching = conflict.candidates.filter((_, index) => row.instances[index] !== null);
      let choice: string | undefined;
      if (row.structural || row.identical) {
        choice = matching[0].key;
      } else {
        choice = resolutions[settingResolutionKey(conflict, row.key)];
        if (!choice) {
          hasUnresolved = true;
          continue;
        }
        if (!matching.some((candidate) => candidate.key === choice)) {
          throw new Error(`Invalid value selection for ${row.id}`);
        }
      }
      choices.set(row.key, choice);
    }
    if (hasUnresolved) {
      unresolved.push(conflict);
      continue;
    }

    const [blocker] = mergeBlockers(sources, [conflict]);
    if (blocker) throw new Error(blocker);
    const owner = settingConflictOwner(conflict, resolutions);
    if (!owner) throw new Error('Could not determine which policy should contain the merged setting.');

    const nodes = conflict.candidates.map((candidate) => ({
      key: candidate.key,
      instance: candidate.settingInstance as Record<string, unknown>,
    }));
    const merged = mergeNode(nodes, choices);
    for (const candidate of conflict.candidates) {
      replacements.set(candidate.key, { owner: candidate.key === owner.key, settingInstance: merged });
    }
  }

  return {
    sources: sources.map((source) => ({
      ...source,
      policy: {
        ...source.policy,
        settings: source.policy.settings.flatMap((setting, index) => {
          const key = `${source.directory}/${source.file}:${index}`;
          const replacement = replacements.get(key);
          if (!replacement) return [setting];
          return replacement.owner ? [{ ...setting, settingInstance: replacement.settingInstance }] : [];
        }),
      },
    })),
    unresolved,
  };
}
