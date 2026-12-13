import type { ApplicationCommandOptionChoiceData, AutocompleteInteraction } from 'discord.js';
import type { CommandContext } from '../commands/types.js';
import { formatIdr } from '../utils/format.js';

export function buildProductAutocompleteChoices(
  context: CommandContext,
  queryRaw: string,
  options: { preferAutoFirst?: boolean } = {},
): Array<ApplicationCommandOptionChoiceData<number>> {
  const query = queryRaw.trim().toLowerCase();
  const products = context.catalogRepo.listProducts({ includeDeleted: false });

  const sorted = [...products].sort((a, b) => {
    if (options.preferAutoFirst && a.deliveryMode !== b.deliveryMode) {
      return a.deliveryMode === 'AUTO' ? -1 : 1;
    }
    if (a.active !== b.active) {
      return a.active ? -1 : 1;
    }
    return a.id - b.id;
  });

  const filtered = sorted.filter((p) => {
    if (!query) return true;
    return p.name.toLowerCase().includes(query) || String(p.id) === query;
  });

  return filtered.slice(0, 25).map((p) => {
    const stockTag =
      p.deliveryMode === 'AUTO'
        ? `Stok: ${context.inventoryRepo.countAvailable(p.id, null)}`
        : 'Manual';
    const inactiveTag = p.active ? '' : ' [Nonaktif]';
    const label = `${p.name} — ${formatIdr(p.price)} (${stockTag})${inactiveTag}`.slice(0, 100);
    return { name: label, value: p.id };
  });
}

export function buildCategoryAutocompleteChoices(
  context: CommandContext,
  queryRaw: string,
): Array<ApplicationCommandOptionChoiceData<number>> {
  const query = queryRaw.trim().toLowerCase();
  const categories = context.catalogRepo.listCategories({ activeOnly: true });

  return categories
    .filter((c) => !query || c.name.toLowerCase().includes(query) || String(c.id) === query)
    .slice(0, 25)
    .map((c) => ({
      name: c.name.slice(0, 100),
      value: c.id,
    }));
}

export function buildPaymentMethodAutocompleteChoices(
  context: CommandContext,
  queryRaw: string,
): Array<ApplicationCommandOptionChoiceData<number>> {
  const query = queryRaw.trim().toLowerCase();
  const methods = context.paymentRepo.listMethods({ activeOnly: false });

  return methods
    .filter(
      (m) =>
        !query ||
        m.label.toLowerCase().includes(query) ||
        m.destinationName.toLowerCase().includes(query) ||
        String(m.id) === query,
    )
    .slice(0, 25)
    .map((m) => ({
      name: `${m.label} — ${m.destinationName} [${m.active ? 'Aktif' : 'Nonaktif'}]`.slice(0, 100),
      value: m.id,
    }));
}

export async function respondProductAutocomplete(
  interaction: AutocompleteInteraction,
  context: CommandContext,
  options: { preferAutoFirst?: boolean } = {},
): Promise<void> {
  const focused = interaction.options.getFocused(true);
  if (focused.name === 'produk') {
    const choices = buildProductAutocompleteChoices(context, String(focused.value ?? ''), options);
    await interaction.respond(choices);
    return;
  }
  if (focused.name === 'kategori') {
    const choices = buildCategoryAutocompleteChoices(context, String(focused.value ?? ''));
    await interaction.respond(choices);
    return;
  }
  if (focused.name === 'metode') {
    const choices = buildPaymentMethodAutocompleteChoices(context, String(focused.value ?? ''));
    await interaction.respond(choices);
    return;
  }
  await interaction.respond([]);
}
