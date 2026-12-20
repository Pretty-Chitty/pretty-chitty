import type {
  SelectableChoice,
  SelectableCondition,
  SelectablePlayerCounts,
  SelectablePropertyInfo,
  SelectableRestrictions,
} from "./Annotations";

// Pure data in, pure data out: hosts (the site, the Discord flow) can copy this file as-is and
// resolve published `configurationOptions` exactly as the engine does.

/** An answer to one option: a choice id, or the ids picked for a `multiple` option */
export type MatchOptionValue = string | string[];

/** A question as it should be shown for the current player count and answers */
export interface AvailableMatchOption {
  option: SelectablePropertyInfo;
  /** The choices offered, in declared order */
  choices: SelectableChoice[];
  /** The resolved answer, always one of `choices` (a subset of them for `multiple`) */
  value: MatchOptionValue;
}

export interface ResolvedMatchOptions {
  /** The questions to show, in declared order. Hidden questions are left out. */
  visible: AvailableMatchOption[];
  /**
   * A value for every option, hidden ones included (they keep their default). This is what a
   * match should be started with.
   */
  values: Record<string, MatchOptionValue>;
}

/** Whether `playerCount` is allowed. An unknown count (undefined) passes. */
export function playerCountAllowed(players: SelectablePlayerCounts | undefined, playerCount?: number): boolean {
  if (!players || playerCount === undefined) return true;
  if (Array.isArray(players)) return players.includes(playerCount);
  return (players.min === undefined || playerCount >= players.min) && (players.max === undefined || playerCount <= players.max);
}

/** Whether a condition matches the answers; an array of clauses matches when any one does */
export function conditionMatches(condition: SelectableCondition, answers: Record<string, MatchOptionValue | undefined>): boolean {
  const clauses = Array.isArray(condition) ? condition : [condition];
  return clauses.some((clause) =>
    Object.entries(clause).every(([field, wanted]) => {
      const answer = answers[field];
      if (answer === undefined) return false;
      const ids = Array.isArray(wanted) ? wanted : [wanted];
      return Array.isArray(answer) ? answer.some((id) => ids.includes(id)) : ids.includes(answer);
    }),
  );
}

/** Whether something carrying restrictions is offered for this player count and these answers */
export function restrictionsAllow(
  r: SelectableRestrictions,
  playerCount: number | undefined,
  answers: Record<string, MatchOptionValue | undefined>,
): boolean {
  if (!playerCountAllowed(r.players, playerCount)) return false;
  if (r.when !== undefined && !conditionMatches(r.when, answers)) return false;
  if (r.whenNot !== undefined && conditionMatches(r.whenNot, answers)) return false;
  return true;
}

/**
 * Works out which questions and choices to offer, and the answer each one resolves to, given the
 * player count and the answers chosen so far. Questions are resolved in declared order, so a
 * condition sees the resolved answers of the questions before it (a hidden question counts as its
 * default).
 *
 * A single-select answer that isn't offered falls back to the default, then the first offered
 * choice. A multi-select answer drops any ids that aren't offered. A missing answer is the default.
 *
 * @param playerCount - Leave undefined to ignore `players` restrictions
 */
export function resolveMatchOptions(
  configOptions: SelectablePropertyInfo[],
  playerCount: number | undefined,
  answers: Record<string, unknown> = {},
): ResolvedMatchOptions {
  const visible: AvailableMatchOption[] = [];
  const values: Record<string, MatchOptionValue> = {};
  for (const option of configOptions) {
    const { config, fieldName, currentValue } = option;
    const requested = answers[fieldName] !== undefined ? answers[fieldName] : currentValue;
    const choices = restrictionsAllow(config, playerCount, values)
      ? config.choices.filter((c) => restrictionsAllow(c, playerCount, values))
      : [];
    if (choices.length === 0) {
      if (currentValue !== undefined) values[fieldName] = currentValue;
      continue;
    }
    const offered = new Set(choices.map((c) => c.id));
    let value: MatchOptionValue;
    if (config.multiple) {
      value = (Array.isArray(requested) ? requested : []).filter((id): id is string => offered.has(id));
    } else if (typeof requested === "string" && offered.has(requested)) {
      value = requested;
    } else if (typeof currentValue === "string" && offered.has(currentValue)) {
      value = currentValue;
    } else {
      value = choices[0].id;
    }
    values[fieldName] = value;
    visible.push({ option, choices, value });
  }
  return { visible, values };
}

/**
 * Lists mistakes in the restrictions: conditions naming a field that isn't declared earlier, or
 * choice ids that don't exist. An empty list means the options are sound.
 */
export function checkMatchOptionRestrictions(configOptions: SelectablePropertyInfo[]): string[] {
  const problems: string[] = [];
  const earlier = new Map<string, Set<string>>();
  const check = (where: string, condition: SelectableCondition | undefined) => {
    if (condition === undefined) return;
    for (const clause of Array.isArray(condition) ? condition : [condition]) {
      for (const [field, wanted] of Object.entries(clause)) {
        const ids = earlier.get(field);
        if (!ids) {
          problems.push(`${where}: condition names "${field}", which is not an option declared earlier`);
          continue;
        }
        for (const id of Array.isArray(wanted) ? wanted : [wanted]) {
          if (!ids.has(id)) problems.push(`${where}: "${field}" has no choice "${id}"`);
        }
      }
    }
  };
  for (const { fieldName, config } of configOptions) {
    check(fieldName, config.when);
    check(fieldName, config.whenNot);
    for (const choice of config.choices) {
      check(`${fieldName}.${choice.id}`, choice.when);
      check(`${fieldName}.${choice.id}`, choice.whenNot);
    }
    earlier.set(fieldName, new Set(config.choices.map((c) => c.id)));
  }
  return problems;
}
