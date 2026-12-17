import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import { ambilStokCommand } from './ambil-stok.js';
import { announceCommand } from './announce.js';
import { cekStokCommand } from './cek-stok.js';
import { createGrupRobloxCommand } from './grup-roblox.js';
import { createKirimManualCommand } from './kirim-manual.js';
import { createOrderAdminCommand } from './order-admin.js';
import { createOrderCommand } from './order.js';
import { createPanelCommand } from './panel.js';
import { paymentMethodCommand } from './payment-method.js';
import { produkCommand } from './produk.js';
import { profilCommand } from './profil.js';
import { createRekberCommand } from './rekber.js';
import { statusCommand } from './status.js';
import { stokCommand } from './stok.js';
import { createTicketCommand } from './ticket.js';
import type { SlashCommand } from './types.js';
import { vouchCommand } from './vouch.js';

export function createRegisteredCommands(settingsRepo?: GuildSettingsRepository): SlashCommand[] {
  const safeSettingsRepo =
    settingsRepo ?? ({ findByGuildId: () => null } as unknown as GuildSettingsRepository);
  const orderCmd = createOrderCommand(settingsRepo);
  const orderAdminCmd = createOrderAdminCommand(safeSettingsRepo);
  const panelCmd = createPanelCommand(safeSettingsRepo);
  const kirimManualCmd = createKirimManualCommand(safeSettingsRepo);
  const grupRobloxCmd = createGrupRobloxCommand(safeSettingsRepo);
  const rekberCmd = createRekberCommand(safeSettingsRepo);
  const ticketCmd = createTicketCommand(safeSettingsRepo);

  return [
    panelCmd,
    announceCommand,
    produkCommand,
    stokCommand,
    cekStokCommand,
    ambilStokCommand,
    kirimManualCmd,
    grupRobloxCmd,
    rekberCmd,
    ticketCmd,
    paymentMethodCommand,
    orderCmd,
    orderAdminCmd,
    profilCommand,
    vouchCommand,
    statusCommand,
  ];
}

export function serializeCommandsForDiscord() {
  return createRegisteredCommands().map((command) => command.data.toJSON());
}
