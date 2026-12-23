export type AgentSkill = { name: string; description: string; reference: string };

/** Only the unfinished slash token on the final line is a picker query. */
export function skillQuery(text: string): string | undefined {
  const line = text.slice(text.lastIndexOf("\n") + 1);
  if (!line.startsWith("/") || /[^\p{L}\p{M}\p{N}_-]/u.test(line.slice(1))) return undefined;
  return line.slice(1).toLowerCase();
}

export function matchingSkills(text: string, skills: AgentSkill[]) {
  const query = skillQuery(text);
  return query === undefined ? [] : skills.filter(skill =>
    skill.name.toLowerCase().includes(query) || skill.description.toLowerCase().includes(query));
}

export function insertSkill(text: string, skill: AgentSkill) {
  return text.slice(0, text.lastIndexOf("\n") + 1) + skill.reference + " ";
}
