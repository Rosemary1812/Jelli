export type AgentSkill = { name: string; description: string; reference: string };

/** Infer the end of the edit even on hosts that report text before the new selection. */
export function editEnd(before: string, after: string) {
  if (after.length >= before.length && after.startsWith(before)) return after.length;
  let start = 0, end = after.length, prev = before.length;
  while (start < prev && start < end && before[start] === after[start]) start++;
  while (end > start && prev > start && after[end - 1] === before[prev - 1]) { end--; prev--; }
  return end;
}

/** Only a standalone slash token on the edited line is a picker query. */
export function skillQuery(text: string, end = text.length): string | undefined {
  if (end !== text.length && text[end] !== "\n") return undefined;
  const line = text.slice(end ? text.lastIndexOf("\n", end - 1) + 1 : 0, end);
  if (!line.startsWith("/") || /[^\p{L}\p{M}\p{N}_-]/u.test(line.slice(1))) return undefined;
  return line.slice(1).toLowerCase();
}

export function matchingSkills(text: string, skills: AgentSkill[], end = text.length) {
  const query = skillQuery(text, end);
  return query === undefined ? [] : skills.filter(skill =>
    skill.name.toLowerCase().includes(query) || skill.description.toLowerCase().includes(query));
}

export function insertSkill(text: string, skill: AgentSkill, end = text.length) {
  const prefix = text.slice(0, end);
  return prefix.slice(0, prefix.lastIndexOf("\n") + 1) + skill.reference + " " + text.slice(end);
}
