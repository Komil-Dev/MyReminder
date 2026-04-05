const { Telegraf, Markup } = require("telegraf");
const cron = require("node-cron");
const low = require("lowdb");
const FileSync = require("lowdb/adapters/FileSync");

// ===== CONFIG =====
const BOT_TOKEN = "8776937435:AAEY7PHwQA25zvNhzey464GfXF-Gjs6WGKs";
const ADMIN_ID = 6681379041;

// ===== BOT INIT =====
const bot = new Telegraf(BOT_TOKEN);

// ===== DB =====
const adapter = new FileSync("db.json");
const db = low(adapter);

db.defaults({
  users: {},
  expenses: [],
  tasks: [],
  streak: { count: 0, lastDate: null },
}).write();

// ===== HELPERS =====
function getUser(id) {
  if (!db.get("users").has(String(id)).value()) {
    db.get("users")
      .set(String(id), {
        balance: 0,
        totalEarned: 0,
        totalSpent: 0,
      })
      .write();
  }
  return db.get(`users.${id}`).value();
}

function formatNum(n) {
  return Number(n).toLocaleString("ko-KR");
}

function todayStr() {
  return new Date().toISOString().split("T")[0];
}

function getWeekExpenses(userId) {
  const now = new Date();
  const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);
  return db
    .get("expenses")
    .filter((e) => e.user === String(userId) && new Date(e.date) >= weekAgo)
    .value();
}

function getMonthExpenses(userId) {
  const now = new Date();
  return db
    .get("expenses")
    .filter((e) => {
      const d = new Date(e.date);
      return e.user === String(userId) && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    })
    .value();
}

function groupByCategory(expenses) {
  const map = {};
  expenses.forEach((e) => {
    const cat = e.category || "other";
    map[cat] = (map[cat] || 0) + e.amount;
  });
  return map;
}

function categoryEmoji(cat) {
  const map = {
    food: "🍔",
    transport: "🚌",
    education: "📚",
    health: "💊",
    shopping: "🛍",
    entertainment: "🎮",
    cafe: "☕",
    other: "📦",
  };
  return (map[cat] || "📦") + " " + cat;
}

function updateStreak() {
  const today = todayStr();
  const streak = db.get("streak").value();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yStr = yesterday.toISOString().split("T")[0];

  if (streak.lastDate === today) return streak.count;

  let newCount = streak.lastDate === yStr ? streak.count + 1 : 1;
  db.set("streak", { count: newCount, lastDate: today }).write();
  return newCount;
}

// ===== MAIN MENU =====
const mainMenu = Markup.inlineKeyboard([
  [Markup.button.callback("📅 Reja", "plan"), Markup.button.callback("💰 Balans", "balance")],
  [Markup.button.callback("➕ Qo'shish", "add_money"), Markup.button.callback("➖ Xarajat", "spend_money")],
  [Markup.button.callback("📊 Hisobot", "report"), Markup.button.callback("📋 Bugungi vazifalar", "tasks")],
  [Markup.button.callback("🏆 Streak", "streak"), Markup.button.callback("⚙️ Kategoriyalar", "categories")],
]);

// ===== START =====
bot.start((ctx) => {
  getUser(ctx.from.id);
  ctx.replyWithHTML(
    `👋 <b>Salom!</b>\n\nPersonal Assistant botingizga xush kelibsiz.\nPastdagi menyudan foydalaning:`,
    mainMenu,
  );
});

bot.command("menu", (ctx) => {
  ctx.reply("📱 Asosiy menyu:", mainMenu);
});

// ===== PLAN =====
bot.action("plan", (ctx) => {
  ctx.answerCbQuery();
  ctx.editMessageText(
    `📅 KUNLIK REJA

🌅 ERTALAB
┌ 05:30 – 06:00  📖 University tayyorgarlik
├ 06:00 – 06:20  🇰🇷 Koreys tili
└ 06:20 – 06:30  📕 Kitob (5 bet)

🏫 KUN
└ 09:00 – 15:00  🎓 Universtet

📘 KECHQURUN
┌ 15:30 – 16:00  ☕ Dam olish
├ 16:00 – 17:30  📝 Dars takrorlash
└ 17:30 – 18:30  🇰🇷 Koreys amaliyot

🌙 KUN YAKUNI
┌ 22:00 – 22:30  📔 Kun yozuvi
├ 22:30 – 23:00  💡 Engil o'qish
└ 23:00          😴 Uxlash`,
    Markup.inlineKeyboard([[Markup.button.callback("🔙 Orqaga", "back_menu")]]),
  );
});

// ===== BALANCE =====
bot.action("balance", (ctx) => {
  ctx.answerCbQuery();
  const u = getUser(ctx.from.id);
  const today = db
    .get("expenses")
    .filter((e) => e.user === String(ctx.from.id) && e.date.startsWith(todayStr()))
    .value();
  const todaySpent = today.reduce((s, e) => s + e.amount, 0);

  ctx.editMessageText(
    `💰 BALANS

💵 Joriy: ${formatNum(u.balance)} KRW
📈 Jami kirim: ${formatNum(u.totalEarned)} KRW
📉 Jami chiqim: ${formatNum(u.totalSpent)} KRW
🗓 Bugun sarflandi: ${formatNum(todaySpent)} KRW`,
    Markup.inlineKeyboard([
      [Markup.button.callback("➕ Qo'shish", "add_money"), Markup.button.callback("➖ Sarflash", "spend_money")],
      [Markup.button.callback("🔙 Orqaga", "back_menu")],
    ]),
  );
});

// ===== ADD MONEY =====
bot.action("add_money", (ctx) => {
  ctx.answerCbQuery();
  ctx.editMessageText(
    `➕ PUL QO'SHISH

Formatlar:
• /add 50000
• /add 50000 stipendiya
• /add 30000 ish_haqi`,
    Markup.inlineKeyboard([[Markup.button.callback("🔙 Orqaga", "back_menu")]]),
  );
});

bot.command("add", (ctx) => {
  const id = String(ctx.from.id);
  const parts = ctx.message.text.split(" ");
  const amount = parseInt(parts[1]);
  const label = parts[2] || "kirim";

  if (isNaN(amount) || amount <= 0) {
    return ctx.reply("❌ Noto'g'ri format. Misol: /add 50000 stipendiya");
  }

  const u = getUser(id);
  db.set(`users.${id}.balance`, u.balance + amount)
    .set(`users.${id}.totalEarned`, u.totalEarned + amount)
    .write();

  ctx.replyWithHTML(
    `✅ <b>+${formatNum(amount)} KRW</b> qo'shildi\n` +
      `📌 Sabab: ${label}\n` +
      `💰 Balans: <b>${formatNum(u.balance + amount)} KRW</b>`,
  );
});

// ===== SPEND =====
bot.action("spend_money", (ctx) => {
  ctx.answerCbQuery();
  ctx.editMessageText(
    `➖ XARAJAT QO'SHISH

Format: /spend miqdor kategoriya [izoh]

Kategoriyalar:
🍔 food      🚌 transport
📚 education 💊 health
🛍 shopping  🎮 entertainment
☕ cafe      📦 other

Misol:
/spend 8000 food tushlik
/spend 1500 transport avtobus`,
    Markup.inlineKeyboard([[Markup.button.callback("🔙 Orqaga", "back_menu")]]),
  );
});

bot.command("spend", (ctx) => {
  const id = String(ctx.from.id);
  const parts = ctx.message.text.split(" ");
  const amount = parseInt(parts[1]);
  const category = parts[2] || "other";
  const note = parts.slice(3).join(" ") || "";

  if (isNaN(amount) || amount <= 0) {
    return ctx.reply("❌ Format: /spend 5000 food tushlik");
  }

  const u = getUser(id);
  if (u.balance < amount) {
    return ctx.replyWithHTML(`⚠️ Balans yetarli emas!\n💰 Joriy balans: <b>${formatNum(u.balance)} KRW</b>`);
  }

  db.set(`users.${id}.balance`, u.balance - amount)
    .set(`users.${id}.totalSpent`, (u.totalSpent || 0) + amount)
    .write();

  db.get("expenses")
    .push({
      user: id,
      amount,
      category,
      note,
      date: new Date().toISOString(),
    })
    .write();

  updateStreak();

  ctx.replyWithHTML(
    `📤 <b>-${formatNum(amount)} KRW</b>\n` +
      `${categoryEmoji(category)}${note ? ` — ${note}` : ""}\n` +
      `💰 Qoldi: <b>${formatNum(u.balance - amount)} KRW</b>`,
  );
});

// ===== QUICK SPEND =====
bot.command("f", (ctx) => quickSpend(ctx, "food"));
bot.command("t", (ctx) => quickSpend(ctx, "transport"));
bot.command("c", (ctx) => quickSpend(ctx, "cafe"));
bot.command("e", (ctx) => quickSpend(ctx, "education"));

function quickSpend(ctx, category) {
  const id = String(ctx.from.id);
  const parts = ctx.message.text.split(" ");
  const amount = parseInt(parts[1]);
  const note = parts.slice(2).join(" ");
  if (isNaN(amount) || amount <= 0) return ctx.reply("❌ /f 5000 tushlik");
  const u = getUser(id);
  db.set(`users.${id}.balance`, u.balance - amount)
    .set(`users.${id}.totalSpent`, (u.totalSpent || 0) + amount)
    .write();
  db.get("expenses").push({ user: id, amount, category, note, date: new Date().toISOString() }).write();
  updateStreak();
  ctx.replyWithHTML(
    `${categoryEmoji(category)} <b>-${formatNum(amount)}</b>${note ? " " + note : ""} | 💰 ${formatNum(u.balance - amount)} KRW`,
  );
}

// ===== REPORT =====
bot.action("report", (ctx) => {
  ctx.answerCbQuery();
  ctx.editMessageText(
    "📊 Hisobot turini tanlang:",
    Markup.inlineKeyboard([
      [Markup.button.callback("📆 Bugun", "rep_today"), Markup.button.callback("📅 Hafta", "rep_week")],
      [Markup.button.callback("🗓 Oy", "rep_month"), Markup.button.callback("🏷 Kategoriya", "rep_cat")],
      [Markup.button.callback("🔙 Orqaga", "back_menu")],
    ]),
  );
});

bot.action("rep_today", (ctx) => {
  ctx.answerCbQuery();
  const id = String(ctx.from.id);
  const today = todayStr();
  const exps = db
    .get("expenses")
    .filter((e) => e.user === id && e.date.startsWith(today))
    .value();

  if (exps.length === 0) {
    return ctx.editMessageText(
      "📭 Bugun xarajat yo'q.",
      Markup.inlineKeyboard([[Markup.button.callback("🔙", "report")]]),
    );
  }

  const total = exps.reduce((s, e) => s + e.amount, 0);
  let txt = `📆 BUGUNGI XARAJATLAR\n${"─".repeat(25)}\n`;
  exps.forEach((e) => {
    const t = new Date(e.date).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    txt += `${t}  ${categoryEmoji(e.category)}  ${formatNum(e.amount)}₩${e.note ? `  (${e.note})` : ""}\n`;
  });
  txt += `${"─".repeat(25)}\nJami: ${formatNum(total)} KRW`;

  ctx.editMessageText(txt, Markup.inlineKeyboard([[Markup.button.callback("🔙", "report")]]));
});

bot.action("rep_week", (ctx) => {
  ctx.answerCbQuery();
  const exps = getWeekExpenses(ctx.from.id);
  if (exps.length === 0)
    return ctx.editMessageText(
      "📭 Hafta xarajat yo'q.",
      Markup.inlineKeyboard([[Markup.button.callback("🔙", "report")]]),
    );

  const total = exps.reduce((s, e) => s + e.amount, 0);
  const cats = groupByCategory(exps);
  let txt = `📅 SO'NGI 7 KUN\n${"─".repeat(25)}\n`;
  Object.entries(cats)
    .sort((a, b) => b[1] - a[1])
    .forEach(([cat, amt]) => {
      const pct = ((amt / total) * 100).toFixed(0);
      txt += `${categoryEmoji(cat)}: ${formatNum(amt)}₩ (${pct}%)\n`;
    });
  txt += `${"─".repeat(25)}\nJami: ${formatNum(total)} KRW\nSarflar soni: ${exps.length}`;

  ctx.editMessageText(txt, Markup.inlineKeyboard([[Markup.button.callback("🔙", "report")]]));
});

bot.action("rep_month", (ctx) => {
  ctx.answerCbQuery();
  const exps = getMonthExpenses(ctx.from.id);
  const u = getUser(ctx.from.id);
  if (exps.length === 0)
    return ctx.editMessageText(
      "📭 Bu oy xarajat yo'q.",
      Markup.inlineKeyboard([[Markup.button.callback("🔙", "report")]]),
    );

  const total = exps.reduce((s, e) => s + e.amount, 0);
  const avg = Math.round(total / new Date().getDate());
  const cats = groupByCategory(exps);
  let txt = `🗓 OY HISOBOTI\n${"─".repeat(25)}\n`;
  Object.entries(cats)
    .sort((a, b) => b[1] - a[1])
    .forEach(([cat, amt]) => {
      txt += `${categoryEmoji(cat)}: ${formatNum(amt)}₩\n`;
    });
  txt +=
    `${"─".repeat(25)}\n` +
    `Jami: ${formatNum(total)} KRW\n` +
    `Kunlik o'rtacha: ${formatNum(avg)} KRW\n` +
    `Joriy balans: ${formatNum(u.balance)} KRW`;

  ctx.editMessageText(txt, Markup.inlineKeyboard([[Markup.button.callback("🔙", "report")]]));
});

bot.action("rep_cat", (ctx) => {
  ctx.answerCbQuery();
  const exps = getMonthExpenses(ctx.from.id);
  const cats = groupByCategory(exps);
  const total = exps.reduce((s, e) => s + e.amount, 0);

  if (!total)
    return ctx.editMessageText("📭 Ma'lumot yo'q.", Markup.inlineKeyboard([[Markup.button.callback("🔙", "report")]]));

  let txt = `🏷 KATEGORIYA BO'YICHA (bu oy)\n${"─".repeat(25)}\n`;
  Object.entries(cats)
    .sort((a, b) => b[1] - a[1])
    .forEach(([cat, amt]) => {
      const pct = ((amt / total) * 100).toFixed(1);
      const bar = "█".repeat(Math.round(pct / 5)) + "░".repeat(20 - Math.round(pct / 5));
      txt += `${categoryEmoji(cat)}\n${bar} ${pct}%\n${formatNum(amt)} KRW\n\n`;
    });

  ctx.editMessageText(txt, Markup.inlineKeyboard([[Markup.button.callback("🔙", "report")]]));
});

// ===== TASKS =====
bot.action("tasks", (ctx) => {
  ctx.answerCbQuery();
  showTasks(ctx, true);
});

function showTasks(ctx, edit = false) {
  const today = todayStr();
  const tasks = db
    .get("tasks")
    .filter((t) => t.date === today)
    .value();

  let txt = `📋 BUGUNGI VAZIFALAR (${today})\n${"─".repeat(25)}\n`;
  if (tasks.length === 0) {
    txt += "Vazifa yo'q.\n\n/task Vazifa nomi — qo'shish";
  } else {
    tasks.forEach((t, i) => {
      txt += `${t.done ? "✅" : "⬜"} ${i + 1}. ${t.text}\n`;
    });
    const done = tasks.filter((t) => t.done).length;
    txt += `\n${done}/${tasks.length} bajarildi`;
  }

  const keyboard = [];
  tasks.slice(0, 8).forEach((t, i) => {
    if (!t.done) keyboard.push([Markup.button.callback(`✅ ${i + 1}. ${t.text.slice(0, 25)}`, `done_${t.id}`)]);
  });
  keyboard.push([
    Markup.button.callback("🗑 Tozalash", "clear_tasks"),
    Markup.button.callback("🔙 Orqaga", "back_menu"),
  ]);

  const opts = Markup.inlineKeyboard(keyboard);
  if (edit) ctx.editMessageText(txt, opts);
  else ctx.reply(txt, opts);
}

bot.command("task", (ctx) => {
  const text = ctx.message.text.split(" ").slice(1).join(" ").trim();
  if (!text) return ctx.reply("Format: /task Vazifa nomi");
  db.get("tasks").push({ id: Date.now(), text, done: false, date: todayStr() }).write();
  ctx.reply(`✅ Qo'shildi: ${text}`);
});

// ===== TASKS DONE (regex — works for all IDs dynamically) =====
bot.action(/^done_(\d+)$/, (ctx) => {
  const id = parseInt(ctx.match[1]);
  db.get("tasks").find({ id }).assign({ done: true }).write();
  ctx.answerCbQuery("✅ Bajarildi!");
  showTasks(ctx, true);
});

bot.action("clear_tasks", (ctx) => {
  ctx.answerCbQuery();
  const today = todayStr();
  const remaining = db
    .get("tasks")
    .filter((t) => t.date !== today)
    .value();
  db.set("tasks", remaining).write();
  ctx.editMessageText(
    "🗑 Bugungi vazifalar tozalandi.",
    Markup.inlineKeyboard([[Markup.button.callback("🔙 Orqaga", "back_menu")]]),
  );
});

// ===== STREAK =====
bot.action("streak", (ctx) => {
  ctx.answerCbQuery();
  const streak = db.get("streak").value();
  const exps = getMonthExpenses(ctx.from.id);
  const emoji =
    streak.count >= 30 ? "🏆" : streak.count >= 14 ? "🥇" : streak.count >= 7 ? "🥈" : streak.count >= 3 ? "🥉" : "🌱";

  ctx.editMessageText(
    `${emoji} STREAK\n${"─".repeat(20)}\n` +
      `🔥 Joriy streak: ${streak.count} kun\n` +
      `📅 Oxirgi sana: ${streak.lastDate || "—"}\n\n` +
      `Bu oy:\n` +
      `💸 ${exps.length} ta xarajat kiritildi\n` +
      `💰 ${formatNum(exps.reduce((s, e) => s + e.amount, 0))} KRW sarflandi\n\n` +
      `Har kuni xarajat kiriting va streakni saqlang!`,
    Markup.inlineKeyboard([[Markup.button.callback("🔙 Orqaga", "back_menu")]]),
  );
});

// ===== CATEGORIES =====
bot.action("categories", (ctx) => {
  ctx.answerCbQuery();
  ctx.editMessageText(
    `⚙️ TEZKOR BUYRUQLAR\n${"─".repeat(25)}\n\n` +
      `/add 50000          — Pul qo'shish\n` +
      `/spend 8000 food    — Xarajat\n\n` +
      `TEZKOR:\n` +
      `/f 5000 tushlik     — 🍔 Ovqat\n` +
      `/t 1500             — 🚌 Transport\n` +
      `/c 3000 latte       — ☕ Kafe\n` +
      `/e 20000            — 📚 Ta'lim\n\n` +
      `VAZIFALAR:\n` +
      `/task Vazifa nomi   — Vazifa qo'shish\n\n` +
      `KATEGORIYALAR:\n` +
      `food, transport, education\n` +
      `health, shopping, entertainment\n` +
      `cafe, other`,
    Markup.inlineKeyboard([[Markup.button.callback("🔙 Orqaga", "back_menu")]]),
  );
});

// ===== BACK =====
bot.action("back_menu", (ctx) => {
  ctx.answerCbQuery();
  ctx.editMessageText("📱 Asosiy menyu:", mainMenu);
});

// ===== TEXT HANDLER =====
bot.on("text", (ctx) => {
  const text = ctx.message.text.trim();
  if (/^\d+$/.test(text)) {
    const amount = parseInt(text);
    ctx.replyWithHTML(
      `💡 <b>${formatNum(amount)} KRW</b> uchun:\n` +
        `/add ${amount} — qo'shish\n` +
        `/spend ${amount} food — sarflash`,
    );
  }
});

// ===== REMINDERS =====
// ── FORMAT: [cron_5min_before, cron_exact, emoji, label, detail_text] ──

// 05:25 — "05:30 Uni tayyorgarlik" oldin ogohlantirish
cron.schedule(
  "25 5 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n📖 05:30 — University tayyorgarlik boshlanadi!\n\nHozir tayyorlan 💪`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 05:30 — Ertalab bloki boshlash
cron.schedule(
  "30 5 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `🌅 ERTALAB VAQTI!\n\n` +
        `📖 05:30 – University tayyorgarlik (30 min)\n` +
        `🇰🇷 06:00 – Koreys tili (20 min)\n` +
        `📕 06:20 – Kitob o'qish (10 min)\n\n` +
        `Sog'lom boshlanish = muvaffaqiyatli kun! 💪`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 05:55 — "06:00 Koreys tili" oldin ogohlantirish
cron.schedule(
  "55 5 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n🇰🇷 06:00 — Koreys tili (20 min)\n\nUniversity tayyorgarlikni tugat!`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 06:15 — "06:20 Kitob o'qish" oldin ogohlantirish
cron.schedule(
  "15 6 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n📕 06:20 — Kitob o'qish (5 bet)\n\nKoreys tilini tugat!`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 08:55 — "09:00 Universitet" oldin ogohlantirish (dush, sesh, chor, pay, jum)
cron.schedule(
  "55 8 * * 1-5",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n🏫 09:00 — Universitet!\n\n📚 Daftarlar bor? 🎒 Sumkani tekshir!\n⏰ Kech qolma!`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 09:00 — Universitet boshlanish
cron.schedule(
  "0 9 * * 1-5",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `🏫 09:00 — Universitet boshlanmoqda!\n\n📚 Daftarlar bor?\n🎒 Sumkani tekshir!\n⏰ Kech qolma!`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 11:55 — "12:00 Tushlik" oldin ogohlantirish
cron.schedule(
  "55 11 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n🍱 12:00 — Tushlik vaqti!\n\nTushlikdan keyin xarajatni yozishni unutma 📝`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 12:00 — Tushlik eslatmasi
cron.schedule(
  "0 12 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `🍱 TUSHLIK VAQTI\n\n` +
        `Ovqatdan keyin xarajatni yozishni unutma:\n` +
        `/f [miqdor] tushlik\n\n` +
        `Masalan: /f 8000 tushlik`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 15:25 — "15:30 Uni tugadi" oldin ogohlantirish
cron.schedule(
  "25 15 * * 1-5",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n🎓 15:30 — Universitet tugaydi!\n\n16:00 dan dars takrorlash boshlanadi 📘`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 15:30 — Uni tugagach
cron.schedule(
  "30 15 * * 1-5",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `🎓 UNIVERSITET TUGADI!\n\n` +
        `📘 16:00 — Dars takrorlash\n` +
        `🇰🇷 17:30 — Koreys amaliyot\n\n` +
        `Dam olish: 15 daqiqa, keyin ishga!\n` +
        `Bugungi xarajatlarni ham yozishni unutma 📝`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 15:55 — "16:00 Dars takrorlash" oldin ogohlantirish
cron.schedule(
  "55 15 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n📝 16:00 — Dars takrorlash (1.5 soat)\n\nDam olishni tugat, ish vaqti!`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 17:25 — "17:30 Koreys amaliyot" oldin ogohlantirish
cron.schedule(
  "25 17 * * *",
  () => {
    bot.telegram.sendMessage(ADMIN_ID, `⏰ 5 daqiqadan keyin:\n🇰🇷 17:30 — Koreys tili amaliyoti!\n\n오늘도 화이팅! 💪`);
  },
  { timezone: "Asia/Seoul" },
);

// 17:30 — Koreys tili vaqti
cron.schedule(
  "30 17 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `🇰🇷 KOREYS TILI VAQTI!\n\n` +
        `오늘도 화이팅! (Bugun ham muvaffaqiyat!)\n\n` +
        `📱 App orqali: Duolingo / Anki\n` +
        `📖 Yangi so'zlar: 10 ta\n` +
        `✍️ Yozish amaliyoti`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 21:55 — "22:00 Kun yozuvi" oldin ogohlantirish
cron.schedule(
  "55 20 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n📔 21:00 — Kun yakunlash vaqti!\n\nXarajatlar va vazifalarni tekshirib qo'y ✅`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 21:00 — Kun yakunlash
cron.schedule(
  "0 21 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `🌙 KUN YAKUNI\n\n` +
        `📋 Vazifalarni tekshir: /menu → Bugungi vazifalar\n` +
        `💰 Xarajatlar kiritildimi? /menu → Hisobot\n` +
        `📔 Kun yozuvini yoz\n\n` +
        `22:30 — Engil o'qish\n` +
        `23:00 — Uxlash vaqti 😴`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 21:55 — "22:00 Kun yozuvi" oldin ogohlantirish
cron.schedule(
  "55 21 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n📔 22:00 — Kun yozuvi vaqti!\n\nBugungi fikrlarni yoz 🖊️`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 22:25 — "22:30 Engil o'qish" oldin ogohlantirish
cron.schedule(
  "25 22 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n💡 22:30 — Engil o'qish vaqti!\n\nKun yozuvini tugat 📔`,
    );
  },
  { timezone: "Asia/Seoul" },
);

// 22:55 — "23:00 Uxlash" oldin ogohlantirish
cron.schedule(
  "55 22 * * *",
  () => {
    bot.telegram.sendMessage(
      ADMIN_ID,
      `⏰ 5 daqiqadan keyin:\n😴 23:00 — Uxlash vaqti!\n\nO'qishni tugat, yaxshi tun! 🌙`,
    );
  },
  { timezone: "Asia/Seoul" },
);

cron.schedule(
  "0 22 * * *",
  () => {
    const id = String(ADMIN_ID);
    const u = getUser(id);
    const today = todayStr();
    const exps = db
      .get("expenses")
      .filter((e) => e.user === id && e.date.startsWith(today))
      .value();
    const total = exps.reduce((s, e) => s + e.amount, 0);
    const tasks = db
      .get("tasks")
      .filter((t) => t.date === today)
      .value();
    const doneTasks = tasks.filter((t) => t.done).length;
    const streak = db.get("streak").value();

    bot.telegram.sendMessage(
      ADMIN_ID,
      `📊 KUNLIK HISOBOT — ${today}\n` +
        `${"─".repeat(28)}\n\n` +
        `💰 Bugun sarflandi: ${formatNum(total)} KRW\n` +
        `💵 Joriy balans: ${formatNum(u.balance)} KRW\n\n` +
        `📋 Vazifalar: ${doneTasks}/${tasks.length} bajarildi\n` +
        `🔥 Streak: ${streak.count} kun\n\n` +
        `Yaxshi tun! Ertaga yana 05:30 da 💪`,
    );
  },
  { timezone: "Asia/Seoul" },
);

cron.schedule(
  "0 20 * * 6",
  () => {
    const id = String(ADMIN_ID);
    const u = getUser(id);
    const exps = getWeekExpenses(id);
    const total = exps.reduce((s, e) => s + e.amount, 0);
    const cats = groupByCategory(exps);

    let txt =
      `📅 HAFTALIK HISOBOT\n` +
      `${"─".repeat(28)}\n\n` +
      `💸 Jami sarflandi: ${formatNum(total)} KRW\n` +
      `💰 Joriy balans: ${formatNum(u.balance)} KRW\n\n` +
      `Kategoriyalar:\n`;

    Object.entries(cats)
      .sort((a, b) => b[1] - a[1])
      .forEach(([cat, amt]) => {
        txt += `  ${categoryEmoji(cat)}: ${formatNum(amt)}₩\n`;
      });

    txt += `\nKelasi hafta ham muvaffaq bo'ling! 🎯`;

    bot.telegram.sendMessage(ADMIN_ID, txt);
  },
  { timezone: "Asia/Seoul" },
);

// ===== LAUNCH =====
bot.launch();
console.log("✅ Bot ishga tushdi!");

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));