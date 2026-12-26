import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, type EmbedBuilder, type Message } from "discord.js";

interface Editable {
  user: { id: string };
  editReply(body: { content?: string; embeds?: EmbedBuilder[]; components?: ActionRowBuilder<ButtonBuilder>[] }): Promise<Message>;
}

export const yesNo = (yes: string, danger = true) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("local:yes").setLabel(yes).setStyle(danger ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder().setCustomId("local:no").setLabel("Cancel").setStyle(ButtonStyle.Secondary),
  );

/** Shows a preview and waits for the same person to press. False on cancel or after two minutes. */
export async function confirm(i: Editable, body: { content?: string; embeds?: EmbedBuilder[] }, yes: string, danger = true): Promise<boolean> {
  const m = await i.editReply({ ...body, components: [yesNo(yes, danger)] });
  try {
    const press = await m.awaitMessageComponent({ componentType: ComponentType.Button, time: 120_000, filter: (p) => p.user.id === i.user.id });
    await press.deferUpdate();
    if (press.customId === "local:yes") return true;
    await i.editReply({ content: "Cancelled. Nothing was changed.", embeds: [], components: [] });
  } catch {
    await i.editReply({ content: "No answer, so nothing was changed.", embeds: [], components: [] });
  }
  return false;
}
