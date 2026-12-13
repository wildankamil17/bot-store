export interface CustomEmojiDef {
  id: string;
  name: string;
  animated: boolean;
  /** Markdown representation usable inside text, embed descriptions/fields, and Components v2 */
  tag: string;
  /** Component emoji object usable in ButtonBuilder.setEmoji(...) and select option emoji */
  button: {
    id: string;
    name: string;
    animated: boolean;
  };
}

function defineEmoji(name: string, id: string, animated = false): CustomEmojiDef {
  return {
    id,
    name,
    animated,
    tag: animated ? `<a:${name}:${id}>` : `<:${name}:${id}>`,
    button: { id, name, animated },
  };
}

/**
 * Live custom Discord emojis verified against the TOKO ACIL server (guild 1434811118190333974).
 * Note: Use `.tag` in Components v2 TextDisplay, embed descriptions, embed field values, and message content.
 * Use `.button` in ButtonBuilder.setEmoji(...). Never put raw `.tag` inside EmbedBuilder.setTitle/setFooter.
 */
export const GUILD_EMOJIS = {
  // Brand & Products
  brand: defineEmoji('Verfied', '1458279238385008771', false),
  robux: defineEmoji('robux', '1458279295360176279', false),
  robuxAnimated: defineEmoji('robux', '1458279295360176279', false),
  roblox: defineEmoji('ROBLOX', '1458279403103715504', false),
  redfinger: defineEmoji('redfinger', '1581482258198696086', false),

  // Status & Verification
  verified: defineEmoji('Verfied', '1458279238385008771', false),
  approved: defineEmoji('check', '1581482900023681095', false),
  disapprove: defineEmoji('cross', '1581483186385330277', false),
  ticks: defineEmoji('ticks', '1581482732805165197', false),
  pending: defineEmoji('pending', '1581482362414432318', false),

  // Store, Pricing & Checkout
  cart: defineEmoji('cart', '1581482627133612264', false),
  shoppingCart: defineEmoji('shoppingcart', '1581482476231200788', false),
  pricetag: defineEmoji('pricetag', '1581482930646024202', false),
  ticket: defineEmoji('ticket', '1581482342009012366', false),
  ticketAlt: defineEmoji('ticket', '1581482712135630849', false),
  payments: defineEmoji('payment', '1581484425915531306', false),
  creditCard: defineEmoji('payment', '1581484425915531306', false),
  paymentMobile: defineEmoji('Payment_mobile', '1458280222368731279', false),
  qris: defineEmoji('qris', '1581484899217580032', false),
  dana: defineEmoji('dana', '1581485090163265690', false),
  seabank: defineEmoji('seabank', '1581485219385577502', false),
  report: defineEmoji('report', '1581483230983495760', false),
  rules: defineEmoji('rules', '1581483280232878081', false),
  bot: defineEmoji('bot', '1581482555725840537', false),

  // Community, VIP & Vouch
  king: defineEmoji('KING', '1458280488132411576', true),
  member: defineEmoji('member', '1581482605965221939', false),
  user: defineEmoji('user', '1581482317929512992', false),
  thankYou: defineEmoji('booster', '1581482531642150962', false),
  heart: defineEmoji('booster', '1581482531642150962', false),

  // Alerts, Security & Helpers
  shield: defineEmoji('shield', '1581482670347784192', false),
  timer: defineEmoji('timer', '1581482774743875764', false),
  warning: defineEmoji('warning', '1581483005543714896', false),
  danger: defineEmoji('rf_alert', '1458280830899191973', true),
  alert: defineEmoji('bell', '1581483100930572318', false),
  announcement: defineEmoji('Exclamation', '1458280677458968707', true),
  arrow: defineEmoji('arrow', '1581482505654243381', false),
  arrowAnimated: defineEmoji('arrow', '1458280365792956519', true),
  arrowGreen: defineEmoji('animatedarrowgreen', '1458280421241520182', true),
  link: defineEmoji('link', '1581482650026381352', false),
  download: defineEmoji('download', '1581482421113847878', false),
  upload: defineEmoji('upload', '1581483326601043988', false),
  refresh: defineEmoji('refresh', '1581482393246761121', false),
  pinned: defineEmoji('pinned', '1581482870164164702', false),
} as const;

export function resolvePaymentMethodEmoji(method: {
  type: 'QRIS' | 'BANK_TRANSFER' | 'EWALLET';
  label: string;
}): CustomEmojiDef {
  const lower = method.label.toLowerCase();
  if (method.type === 'QRIS' || lower.includes('qris')) {
    return GUILD_EMOJIS.qris;
  }
  if (lower.includes('dana')) {
    return GUILD_EMOJIS.dana;
  }
  if (lower.includes('seabank')) {
    return GUILD_EMOJIS.seabank;
  }
  return method.type === 'BANK_TRANSFER' ? GUILD_EMOJIS.payments : GUILD_EMOJIS.paymentMobile;
}
