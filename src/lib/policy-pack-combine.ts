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
  settingIds: string[];
  candidates: SettingCandidate[];
  identical: boolean;
};

export type SettingConflictRow = {
  id: string;
  depth: number;
  instances: Array<unknown | null>;
  repeated: boolean;
  identical: boolean;
  structural: boolean;
  needsChoice: boolean;
};

export type SettingDisplayInfo = {
  displayName: string;
  options: Record<string, string>;
};

type SettingNode = { id: string; depth: number; instance: Record<string, unknown> };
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
    return signature({ type, values });
  }
  return signature(instance);
}

function isStructural(instance: Record<string, unknown>): boolean {
  const type = String(instance['@odata.type'] ?? '');
  return type.endsWith('GroupSettingInstance') || type.endsWith('GroupSettingCollectionInstance');
}

function nodesFor(candidate: SettingCandidate): Map<string, SettingNode> {
  const nodes = new Map<string, SettingNode>();
  for (const node of collectNodes(candidate.settingInstance)) {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  }
  return nodes;
}

export function settingConflictRows(conflict: SettingConflict): SettingConflictRow[] {
  const candidateNodes = conflict.candidates.map(nodesFor);
  const ids = new Map<string, number>();
  const order: string[] = [];
  candidateNodes.forEach((nodes) => {
    for (const id of nodes.keys()) {
      if (!ids.has(id)) order.push(id);
      ids.set(id, (ids.get(id) ?? 0) + 1);
    }
  });

  return order.map((id) => {
    const matching = candidateNodes
      .map((nodes) => nodes.get(id)?.instance)
      .filter((instance): instance is Record<string, unknown> => !!instance);
    const repeated = matching.length > 1;
    const structural = repeated && matching.every(isStructural);
    const identical = repeated && matching.every((instance) => ownValueSignature(instance) === ownValueSignature(matching[0]));
    return {
      id,
      depth: Math.min(...candidateNodes.flatMap((nodes) => nodes.has(id) ? [nodes.get(id)!.depth] : [])),
      instances: candidateNodes.map((nodes) => nodes.get(id)?.instance ?? null),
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

  const rootRow = settingConflictRows(conflict).find((row) => row.id === rootId);
  if (!rootRow?.needsChoice) return conflict.candidates[0] ?? null;

  const selectedKey = resolutions[settingResolutionKey(conflict, rootId)];
  return conflict.candidates.find((candidate) => candidate.key === selectedKey) ?? null;
}

export function settingConflictValueSource(
  conflict: SettingConflict,
  row: SettingConflictRow,
  resolutions: Record<string, string>,
): SettingCandidate | null {
  const selectedKey = row.needsChoice ? resolutions[settingResolutionKey(conflict, row.id)] : undefined;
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
    output.choiceSettingCollectionValue = chosenValues.map((value, index) => {
      const base = isRecord(value) ? value : {};
      const compatible = nodes.filter((node) => {
        const candidateValue = choiceCollection(node.instance)[index];
        return isRecord(candidateValue) && signature(candidateValue.value) === signature(base.value);
      });
      const childNodes = compatible.flatMap((node) => {
        const candidateValue = choiceCollection(node.instance)[index];
        return isRecord(candidateValue) && Array.isArray(candidateValue.children)
          ? candidateValue.children.filter(isRecord).map((instance) => ({ key: node.key, instance }))
          : [];
      });
      return { ...base, children: mergeNodeList(childNodes, choices) };
    });
  }
  return output;
}

export function findSettingConflicts(sources: CombinePolicyFile[]): SettingConflict[] {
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
  const ownerById = new Map<string, number>();
  candidates.forEach((candidate, index) => {
    for (const id of candidate.ids) {
      const previous = ownerById.get(id);
      if (previous === undefined) ownerById.set(id, index);
      else union(index, previous);
    }
  });

  const groups = new Map<number, typeof candidates>();
  candidates.forEach((candidate, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), candidate]);
  });

  return [...groups.values()]
    .filter((group) => group.length > 1)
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
        identical: group.every((candidate) => candidate.signature === group[0].signature),
      };
    });
}

export function resolveSettingConflicts(
  sources: CombinePolicyFile[],
  conflicts: SettingConflict[],
  resolutions: Record<string, string>,
): { sources: CombinePolicyFile[]; unresolved: SettingConflict[] } {
  const replacements = new Map<string, { owner: boolean; settingInstance: Record<string, unknown> }>();
  const unresolved: SettingConflict[] = [];

  for (const conflict of conflicts) {
    const rows = settingConflictRows(conflict);
    const candidateNodes = conflict.candidates.map((candidate) => ({ candidate, nodes: nodesFor(candidate) }));
    const choices = new Map<string, string>();
    let hasUnresolved = false;
    for (const row of rows.filter((item) => item.repeated)) {
      const matching = candidateNodes.filter(({ nodes }) => nodes.has(row.id));
      let choice: string | undefined;
      if (row.structural || row.identical) {
        choice = matching[0].candidate.key;
      } else {
        choice = resolutions[settingResolutionKey(conflict, row.id)];
        if (!choice) {
          hasUnresolved = true;
          continue;
        }
        if (!matching.some(({ candidate }) => candidate.key === choice)) {
          throw new Error(`Invalid value selection for ${row.id}`);
        }
      }
      choices.set(row.id, choice);
    }
    if (hasUnresolved) {
      unresolved.push(conflict);
      continue;
    }

    const rootIds = new Set(conflict.candidates.map((candidate) => candidate.settingDefinitionId));
    if (rootIds.size !== 1) {
      throw new Error('A repeated child setting appears under different parent settings; this overlap cannot be safely merged yet.');
    }
    const templateFamilies = new Set(conflict.candidates.map((candidate) => {
      const source = sources.find((item) => item.directory === candidate.key.split('/')[0] && item.file === candidate.file);
      const template = source?.policy.templateReference;
      return isRecord(template) && typeof template.templateFamily === 'string'
        ? template.templateFamily
        : 'settingsCatalog';
    }));
    if (templateFamilies.size > 1) {
      throw new Error('The overlapping values belong to different Intune policy types and cannot be merged safely.');
    }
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
