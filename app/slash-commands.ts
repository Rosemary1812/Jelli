export type SlashCommand = "/model" | "/permissions";

/** Only native Pi and Codex have an unconditional model-list operation.
 * ACP model discovery depends on the peer; don't advertise it speculatively. */
export function slashCommands(text: string, kernel: string): SlashCommand[] {
  if (!text.startsWith("/") || !kernel) return [];
  const commands: SlashCommand[] = kernel === "pi" || kernel === "codex"
    ? ["/model", "/permissions"] : ["/permissions"];
  return commands.filter(command => command.startsWith(text.toLowerCase()));
}
