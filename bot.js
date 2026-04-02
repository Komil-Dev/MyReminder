const { Telegraf, Markup } = require("telegraf");
const cron = require("node-cron");
const low = require("lowdb");
const FileSync = require("lowdb/adapters/FileSync");
const https = require("https");

// ============================================================
//  CONFIG
// ============================================================
const BOT_TOKEN  = "8776937435:AAEY7PHwQA25zvNhzey464GfXF-Gjs6WGKs";
const ADMIN_ID   = 6681379041;
const CLAUDE_KEY = "YOUR_ANTHROPIC_API_KEY"; // → console.anthropic.com

// ============================================================
//  JADVAL (Seoul vaqti, cron format: 0=Yak 1=Du 2=Se 3=Cho 4=Pa 5=Ju 6=Sha)
//
//  DUSHANBA   (1) — O'qish
//  SESHANBA   (2) — O'qish
//  CHORSHANBA (3) — Ish  08:00–12:00 | 16:00–21:00
//  PAYSHANBA  (4) — O'qish
//  JUMA       (5) — Ish  08:00–12:00 | 16:00–21:00
//  SHANBA     (6) — Dam / Travel
//  YAKSHANBA  (0) — Dam / Travel
// ============================================================

// ============================================================
//  DATABASE
// ============================================================
const db = low(new FileSync("db.json"));
db.defaults({
  users:    {},
  expenses: [],
  tasks:    [],
  streak:   { count: 0, lastDate: null },
  projects: [],
  aiChats:  {},
  workLog:  [],   // Ish kunlari logi
}).write();

// ============================================================
//  HELPERS
// ============================================================
const getUser = id => {
  const s = String(id);
  if (!db.get("users").has(s).value())
    db.get("users").set(s, { balance:0, totalEarned:0, totalSpent:0 }).write();
  return db.get(`users.${s}`).value();
};
const fmt    = n => Number(n).toLocaleString("ko-KR");
const today  = () => new Date().toISOString().split("T")[0];
const catEmoji = c => ({ food:"🍔", transport:"🚌", education:"📚", health:"💊",
  shopping:"🛍", entertainment:"🎮", cafe:"☕", other:"📦" })[c] || "📦";
const byCat = exps => exps.reduce((m,e) => {
  m[e.category] = (m[e.category]||0) + e.amount; return m;
}, {});
const weekExp = uid => {
  const ago = new Date(Date.now() - 7*864e5);
  return db.get("expenses").filter(e => e.user===String(uid) && new Date(e.date)>=ago).value();
};
const monthExp = uid => {
  const now = new Date();
  return db.get("expenses").filter(e => {
    const d = new Date(e.date);
    return e.user===String(uid) && d.getMonth()===now.getMonth() && d.getFullYear()===now.getFullYear();
  }).value();
};
const updateStreak = () => {
  const s = db.get("streak").value();
  const yest = new Date(); yest.setDate(yest.getDate()-1);
  const yStr = yest.toISOString().split("T")[0];
  if (s.lastDate === today()) return s.count;
  const n = s.lastDate===yStr ? s.count+1 : 1;
  db.set("streak", { count:n, lastDate:today() }).write();
  return n;
};
const backBtn = () => Markup.inlineKeyboard([[Markup.button.callback("🔙 Orqaga","back_menu")]]);

// Joriy kun turi (Seoul vaqtida)
function getDayType() {
  const day = new Date().toLocaleString("en-US", { timeZone:"Asia/Seoul", weekday:"long" });
  const map = {
    Monday:"uni", Tuesday:"uni", Wednesday:"work", Thursday:"uni",
    Friday:"work", Saturday:"rest", Sunday:"rest"
  };
  return map[day] || "rest";
}
function getDayName(type) {
  return { uni:"📚 O'qish kuni", work:"💼 Ish kuni", rest:"🌿 Dam olish kuni" }[type];
}

// ============================================================
//  CLAUDE API
// ============================================================
function claudeAPI(messages, system="") {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model:"claude-opus-4-6", max_tokens:1024, system, messages,
    });
    const req = https.request({
      hostname:"api.anthropic.com", path:"/v1/messages", method:"POST",
      headers:{
        "Content-Type":"application/json",
        "x-api-key":CLAUDE_KEY,
        "anthropic-version":"2023-06-01",
      },
    }, res => {
      let d = "";
      res.on("data", c => d+=c);
      res.on("end", () => {
        try { resolve(JSON.parse(d).content?.[0]?.text || "Javob yo'q"); }
        catch { reject(new Error("Parse xato")); }
      });
    });
    req.on("error", reject);
    req.write(body); req.end();
  });
}

const askClaude = (prompt, system="") =>
  claudeAPI([{ role:"user", content:prompt }], system);

const analyzeCode = (code, lang="") =>
  askClaude(code,
    `Sen tajribali dasturchi-mentorsan. Foydalanuvchi ${lang||"kod"} yuboradi.
O'zbek tilida:
1. Kodning maqsadini tushuntir (1-2 gap)
2. Xatolar / zaif joylarni top
3. 3 ta yaxshilash tavsiyasi
4. Kerak bo'lsa yaxshilangan versiya ko'rsat
Qisqa va aniq. Markdown ishlatma.`
  );

async function chatWithClaude(userId, msg) {
  const s = String(userId);
  if (!db.get("aiChats").has(s).value())
    db.get("aiChats").set(s, []).write();
  const hist = db.get(`aiChats.${s}`).value().slice(-10);
  hist.push({ role:"user", content:msg });
  const answer = await claudeAPI(hist,
    `Sen shaxsiy AI assistantsan. Foydalanuvchi: Toshkentlik talaba, Koreyada o'qiydi.
Haftalik jadval: Du/Se/Pa=Universitet, Cho/Ju=Ish (08-12, 16-21), Sha/Yak=Dam/Travel.
Qiziqishlari: Node.js, Python, koreys tili, kitob, sayohat.
Do'stona, qisqa, foydali. O'zbek tilida.`
  );
  hist.push({ role:"assistant", content:answer });
  db.get("aiChats").set(s, hist.slice(-20)).write();
  return answer;
}

// ============================================================
//  BOT
// ============================================================
const bot   = new Telegraf(BOT_TOKEN);
const uMode = {}; // userId → "chat"|"code"|"task"|null

// ── MAIN MENU ──
const mainMenu = Markup.inlineKeyboard([
  [Markup.button.callback("🤖 AI Chat","ai_chat"),    Markup.button.callback("💻 Kod tahlil","ai_code")],
  [Markup.button.callback("📅 Bugungi reja","plan"),  Markup.button.callback("📋 Vazifalar","tasks")],
  [Markup.button.callback("💰 Balans","balance"),     Markup.button.callback("📊 Hisobot","report")],
  [Markup.button.callback("📁 Loyihalar","projects"), Markup.button.callback("🔥 Streak","streak")],
  [Markup.button.callback("🗓 Haftalik jadval","week_schedule")],
  [Markup.button.callback("⚙️ Buyruqlar","commands")],
]);

bot.start(ctx => {
  getUser(ctx.from.id); uMode[ctx.from.id] = null;
  const type = getDayType();
  ctx.replyWithHTML(
    `👋 <b>Salom!</b> Shaxsiy AI assistantingiz.\n\n`+
    `📆 Bugun: <b>${getDayName(type)}</b>\n\n`+
    `🤖 Nima qila olaman:\n`+
    `• Savollarga javob / suhbat\n`+
    `• Kodingizni tahlil va yaxshilash\n`+
    `• Kunlik reja (o'qish/ish/dam)\n`+
    `• Moliyaviy tracking + AI hisobot\n`+
    `• Vazifalar va loyihalar\n\n`+
    `👇 Menyudan tanlang:`, mainMenu
  );
});

bot.command("menu", ctx => {
  uMode[ctx.from.id] = null;
  ctx.reply("📱 Asosiy menyu:", mainMenu);
});

bot.action("back_menu", ctx => {
  ctx.answerCbQuery(); uMode[ctx.from.id] = null;
  ctx.editMessageText("📱 Asosiy menyu:", mainMenu);
});

// ============================================================
//  📅 BUGUNGI REJA (kun turiga qarab)
// ============================================================
bot.action("plan", ctx => {
  ctx.answerCbQuery();
  const type = getDayType();
  let txt = "";

  if (type === "uni") {
    txt =
`📚 O'QISH KUNI — BUGUNGI REJA
${"─".repeat(30)}
🌅 ERTALAB
  05:30 – 06:00  📖 Uni tayyorgarlik (30 min)
  06:00 – 06:20  🇰🇷 Koreys tili (20 min)
  06:20 – 06:30  📕 Kitob (10 min)

🏫 KUN
  09:00 – 15:00  🎓 Universitet

📘 KECHQURUN
  15:30 – 16:00  ☕ Dam olish
  16:00 – 17:30  📝 Dars takrorlash
  17:30 – 18:30  🇰🇷 Koreys amaliyot

🌙 KUN YAKUNI
  21:00 – 21:30  📋 Vazifalarni tekshir
  22:00 – 22:30  📔 Kun yozuvi
  22:30 – 23:00  💡 Engil o'qish
  23:00           😴 Uxlash`;

  } else if (type === "work") {
    txt =
`💼 ISH KUNI — BUGUNGI REJA
${"─".repeat(30)}
🌅 ERTALAB SMENASI
  06:00 – 06:30  🧘 Ertalab tayyorgarlik
  06:30 – 06:50  🇰🇷 Koreys tili (20 min)
  07:00 – 07:30  🚌 Ishga yo'l

  ⏰ 08:00 – 12:00  💼 ISH (1-smena)

☀️ TUN O'RTASI DAM
  12:00 – 13:00  🍱 Tushlik
  13:00 – 14:00  😴 Dam / Nap
  14:00 – 15:00  📚 O'qish / Kitob
  15:00 – 15:30  🇰🇷 Koreys

  ⏰ 16:00 – 21:00  💼 ISH (2-smena)

🌙 KECHQURUN
  21:30 – 22:00  🍜 Kechki ovqat
  22:00 – 22:30  📋 Kun xulosasi + xarajatlar
  23:00           😴 Uxlash`;

  } else {
    txt =
`🌿 DAM OLISH / TRAVEL KUNI
${"─".repeat(30)}
🗺 BUGUN ERKIN KUN!

✅ Tavsiya:
  09:00 – 10:00  🧘 Yengil boshlanish
  10:00 – 12:00  🇰🇷 Koreys tili (chuqur)
  12:00 – 13:00  🍱 Tushlik
  13:00 – 17:00  🗺 Travel / Sayohat / Ko'ngilochar
  17:00 – 18:00  📕 Kitob
  18:00 – 19:00  📝 Haftalik takrorlash (sha kuni)
  21:00 – 22:00  📊 Haftalik hisobot
  23:00           😴 Uxlash

💡 Bu kun o'zing uchun — dam ol!`;
  }

  ctx.editMessageText(txt, backBtn());
});

// ============================================================
//  🗓 HAFTALIK JADVAL
// ============================================================
bot.action("week_schedule", ctx => {
  ctx.answerCbQuery();
  ctx.editMessageText(
`🗓 HAFTALIK JADVAL
${"─".repeat(32)}
📚 DUSHANBA    — O'qish kuni
   05:30 Ertalab routine
   09:00 Universitet
   16:00 Dars takrorlash

📚 SESHANBA    — O'qish kuni
   05:30 Ertalab routine
   09:00 Universitet
   16:00 Dars takrorlash

💼 CHORSHANBA  — Ish kuni
   08:00–12:00 Ish (1-smena)
   12:00–16:00 Dam / O'qish
   16:00–21:00 Ish (2-smena)

📚 PAYSHANBA   — O'qish kuni
   05:30 Ertalab routine
   09:00 Universitet
   16:00 Dars takrorlash

💼 JUMA        — Ish kuni
   08:00–12:00 Ish (1-smena)
   12:00–16:00 Dam / O'qish
   16:00–21:00 Ish (2-smena)

🌿 SHANBA      — Dam / Travel
   Erkin kun + haftalik hisobot

🌿 YAKSHANBA   — Dam / Travel
   Erkin kun + keyingi hafta rejasi
${"─".repeat(32)}
💡 Har kuni 05:30 reminder yuboriladi`,
    backBtn()
  );
});

// ============================================================
//  🤖 AI CHAT
// ============================================================
bot.action("ai_chat", ctx => {
  ctx.answerCbQuery(); uMode[ctx.from.id] = "chat";
  ctx.editMessageText(
    `🤖 <b>AI Chat rejimi</b>\n\nIstalgan narsa yozing.\nSuhbat tarixi saqlanadi (oxirgi 20 xabar).\n\n/clear — tarixni tozalash\n/menu — chiqish`,
    { parse_mode:"HTML", ...backBtn() }
  );
});
bot.command("clear", ctx => {
  db.get("aiChats").set(String(ctx.from.id), []).write();
  ctx.reply("🗑 Suhbat tarixi tozalandi.");
});

// ── AI tezkor buyruq ──
bot.command("ai", async ctx => {
  const q = ctx.message.text.split(" ").slice(1).join(" ").trim();
  if (!q) return ctx.reply("Format: /ai Savolingiz");
  const msg = await ctx.reply("🤔...");
  try {
    const ans = await chatWithClaude(ctx.from.id, q);
    await bot.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{});
    ctx.reply(ans);
  } catch { ctx.reply("❌ API kalitni tekshiring."); }
});

// ============================================================
//  💻 KOD TAHLIL
// ============================================================
bot.action("ai_code", ctx => {
  ctx.answerCbQuery(); uMode[ctx.from.id] = "code";
  ctx.editMessageText(
    `💻 <b>Kod Tahlil rejimi</b>\n\nKod yoki fayl yuboring:\n• Xatolarni topaman\n• Yaxshilash tavsiyalari\n• Tushuntiraman\n\n.js .py .ts .jsx fayllarni ham qabul qilaman.\n\n/menu — chiqish`,
    { parse_mode:"HTML", ...backBtn() }
  );
});

// ============================================================
//  📋 VAZIFALAR
// ============================================================
bot.action("tasks", ctx => { ctx.answerCbQuery(); showTasks(ctx, true); });

function showTasks(ctx, edit=false) {
  const list = db.get("tasks").filter(t => t.date===today()).value();
  const done = list.filter(t => t.done).length;
  const type = getDayType();

  let txt = `📋 BUGUNGI VAZIFALAR — ${getDayName(type)}\n${"─".repeat(28)}\n`;
  if (!list.length) txt += `Vazifa yo'q.\n/task Vazifa nomi — qo'shish`;
  else {
    list.forEach((t,i) => txt += `${t.done?"✅":"⬜"} ${i+1}. ${t.text}\n`);
    txt += `\n${done}/${list.length} bajarildi${done===list.length&&list.length>0?" 🎉":""}`;
  }

  const kb = [];
  list.forEach((t,i) => {
    if (!t.done) kb.push([Markup.button.callback(`✅ ${i+1}. ${t.text.slice(0,28)}`, `done_${t.id}`)]);
  });
  kb.push([
    Markup.button.callback("➕ Yangi", "add_task_prompt"),
    Markup.button.callback("🗑 Tozala", "clear_tasks"),
  ]);
  kb.push([Markup.button.callback("🔙 Orqaga","back_menu")]);

  const opts = Markup.inlineKeyboard(kb);
  if (edit) ctx.editMessageText(txt, opts);
  else ctx.reply(txt, opts);
}

bot.action("add_task_prompt", ctx => {
  ctx.answerCbQuery(); uMode[ctx.from.id] = "task";
  ctx.reply("📝 Vazifa nomini yozing:");
});
bot.command("task", ctx => {
  const text = ctx.message.text.split(" ").slice(1).join(" ").trim();
  if (!text) return ctx.reply("Format: /task Vazifa nomi");
  db.get("tasks").push({ id:Date.now(), text, done:false, date:today() }).write();
  ctx.reply(`✅ Qo'shildi: ${text}`);
});
bot.action(/done_(\d+)/, ctx => {
  db.get("tasks").find({id:parseInt(ctx.match[1])}).assign({done:true}).write();
  ctx.answerCbQuery("✅ Bajarildi!"); showTasks(ctx, true);
});
bot.action("clear_tasks", ctx => {
  ctx.answerCbQuery();
  db.set("tasks", db.get("tasks").filter(t => t.date!==today()).value()).write();
  ctx.editMessageText("🗑 Tozalandi.", backBtn());
});

// ============================================================
//  💰 BALANS & XARAJATLAR
// ============================================================
bot.action("balance", ctx => {
  ctx.answerCbQuery();
  const u = getUser(ctx.from.id);
  const todaySpent = db.get("expenses")
    .filter(e => e.user===String(ctx.from.id) && e.date.startsWith(today()))
    .value().reduce((s,e) => s+e.amount, 0);
  ctx.editMessageText(
    `💰 BALANS\n${"─".repeat(22)}\n\n`+
    `💵 Joriy:       ${fmt(u.balance)} KRW\n`+
    `📈 Jami kirim:  ${fmt(u.totalEarned)} KRW\n`+
    `📉 Jami chiqim: ${fmt(u.totalSpent)} KRW\n`+
    `🗓 Bugun:       ${fmt(todaySpent)} KRW`,
    Markup.inlineKeyboard([
      [Markup.button.callback("➕ Kirim","add_money"), Markup.button.callback("➖ Chiqim","spend_money")],
      [Markup.button.callback("🔙 Orqaga","back_menu")],
    ])
  );
});
bot.action("add_money",   ctx => { ctx.answerCbQuery(); ctx.editMessageText("➕ Format: /add 50000 stipendiya", backBtn()); });
bot.action("spend_money", ctx => { ctx.answerCbQuery(); ctx.editMessageText("➖ Format: /spend 8000 food tushlik\nTezkor: /f /t /c /e", backBtn()); });

bot.command("add", ctx => {
  const id = String(ctx.from.id), p = ctx.message.text.split(" ");
  const amount = parseInt(p[1]), label = p.slice(2).join(" ")||"kirim";
  if (isNaN(amount)||amount<=0) return ctx.reply("❌ /add 50000 stipendiya");
  const u = getUser(id);
  db.set(`users.${id}.balance`, u.balance+amount)
    .set(`users.${id}.totalEarned`, u.totalEarned+amount).write();
  ctx.replyWithHTML(`✅ <b>+${fmt(amount)} KRW</b>\n📌 ${label}\n💰 Balans: <b>${fmt(u.balance+amount)} KRW</b>`);
});

bot.command("spend", ctx => {
  const id = String(ctx.from.id), p = ctx.message.text.split(" ");
  const amount = parseInt(p[1]), category = p[2]||"other", note = p.slice(3).join(" ");
  if (isNaN(amount)||amount<=0) return ctx.reply("❌ /spend 8000 food tushlik");
  const u = getUser(id);
  if (u.balance<amount) return ctx.replyWithHTML(`⚠️ Balans yetarli emas! 💰 <b>${fmt(u.balance)} KRW</b>`);
  db.set(`users.${id}.balance`, u.balance-amount)
    .set(`users.${id}.totalSpent`, (u.totalSpent||0)+amount).write();
  db.get("expenses").push({ user:id, amount, category, note, date:new Date().toISOString() }).write();
  updateStreak();
  ctx.replyWithHTML(`📤 <b>-${fmt(amount)} KRW</b> ${catEmoji(category)}${note?" — "+note:""}\n💰 Qoldi: <b>${fmt(u.balance-amount)} KRW</b>`);
});

function qs(ctx, cat) {
  const id = String(ctx.from.id), p = ctx.message.text.split(" ");
  const amount = parseInt(p[1]), note = p.slice(2).join(" ");
  if (isNaN(amount)||amount<=0) return ctx.reply(`❌ /f 5000 izoh`);
  const u = getUser(id);
  db.set(`users.${id}.balance`, u.balance-amount)
    .set(`users.${id}.totalSpent`, (u.totalSpent||0)+amount).write();
  db.get("expenses").push({ user:id, amount, category:cat, note, date:new Date().toISOString() }).write();
  updateStreak();
  ctx.replyWithHTML(`${catEmoji(cat)} <b>-${fmt(amount)}</b>${note?" "+note:""} | 💰 ${fmt(u.balance-amount)} KRW`);
}
bot.command("f", ctx => qs(ctx,"food"));
bot.command("t", ctx => qs(ctx,"transport"));
bot.command("c", ctx => qs(ctx,"cafe"));
bot.command("e", ctx => qs(ctx,"education"));

// ============================================================
//  📊 HISOBOT
// ============================================================
bot.action("report", ctx => {
  ctx.answerCbQuery();
  ctx.editMessageText("📊 Hisobot turini tanlang:",
    Markup.inlineKeyboard([
      [Markup.button.callback("📆 Bugun","rep_today"), Markup.button.callback("📅 Hafta","rep_week")],
      [Markup.button.callback("🗓 Oy","rep_month"),    Markup.button.callback("🤖 AI Tahlil","rep_ai")],
      [Markup.button.callback("🔙 Orqaga","back_menu")],
    ])
  );
});

bot.action("rep_today", ctx => {
  ctx.answerCbQuery();
  const exps = db.get("expenses").filter(e => e.user===String(ctx.from.id)&&e.date.startsWith(today())).value();
  if (!exps.length) return ctx.editMessageText("📭 Bugun xarajat yo'q.", backBtn());
  const total = exps.reduce((s,e) => s+e.amount, 0);
  let txt = `📆 BUGUN\n${"─".repeat(22)}\n`;
  exps.forEach(e => {
    const t = new Date(e.date).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit"});
    txt += `${t}  ${catEmoji(e.category)}  ${fmt(e.amount)}₩${e.note?" "+e.note:""}\n`;
  });
  txt += `${"─".repeat(22)}\nJami: ${fmt(total)} KRW`;
  ctx.editMessageText(txt, backBtn());
});

bot.action("rep_week", ctx => {
  ctx.answerCbQuery();
  const exps = weekExp(ctx.from.id);
  if (!exps.length) return ctx.editMessageText("📭 Hafta xarajat yo'q.", backBtn());
  const total = exps.reduce((s,e) => s+e.amount, 0), cats = byCat(exps);
  let txt = `📅 SO'NGI 7 KUN\n${"─".repeat(22)}\n`;
  Object.entries(cats).sort((a,b) => b[1]-a[1]).forEach(([cat,amt]) => {
    const pct = ((amt/total)*100).toFixed(0);
    const bar = "█".repeat(Math.round(pct/5)) + "░".repeat(20-Math.round(pct/5));
    txt += `${catEmoji(cat)} ${bar} ${pct}%\n  ${fmt(amt)} KRW\n`;
  });
  txt += `${"─".repeat(22)}\nJami: ${fmt(total)} KRW`;
  ctx.editMessageText(txt, backBtn());
});

bot.action("rep_month", ctx => {
  ctx.answerCbQuery();
  const exps = monthExp(ctx.from.id), u = getUser(ctx.from.id);
  if (!exps.length) return ctx.editMessageText("📭 Bu oy xarajat yo'q.", backBtn());
  const total = exps.reduce((s,e) => s+e.amount, 0);
  const avg = Math.round(total/new Date().getDate()), cats = byCat(exps);
  let txt = `🗓 OY HISOBOTI\n${"─".repeat(22)}\n`;
  Object.entries(cats).sort((a,b) => b[1]-a[1]).forEach(([cat,amt]) => {
    txt += `${catEmoji(cat)}: ${fmt(amt)} KRW\n`;
  });
  txt += `${"─".repeat(22)}\nJami: ${fmt(total)} KRW\nKunlik o'rt.: ${fmt(avg)} KRW\nBalans: ${fmt(u.balance)} KRW`;
  ctx.editMessageText(txt, backBtn());
});

bot.action("rep_ai", async ctx => {
  ctx.answerCbQuery();
  await ctx.editMessageText("🤖 AI tahlil qilmoqda...");
  const u = getUser(ctx.from.id), exps = monthExp(ctx.from.id);
  const total = exps.reduce((s,e) => s+e.amount, 0), cats = byCat(exps);
  try {
    const ans = await askClaude(
      `Talaba moliyasi:\nBalans: ${fmt(u.balance)} KRW\nOy sarfi: ${fmt(total)} KRW\nKategoriyalar: ${JSON.stringify(cats)}\n\n1. Holat bahosi\n2. Eng ko'p sarflangan\n3. 3 ta tejash tavsiyasi\n4. Oylik maqsad\nO'zbek tilida, qisqa.`,
      "Sen moliyaviy maslahatchi. Talaba uchun oddiy va foydali maslahat ber."
    );
    ctx.editMessageText(`🤖 AI MOLIYAVIY TAHLIL\n${"─".repeat(25)}\n\n${ans}`, backBtn());
  } catch { ctx.editMessageText("❌ API kalitni tekshiring.", backBtn()); }
});

// ============================================================
//  📁 LOYIHALAR
// ============================================================
bot.action("projects", ctx => {
  ctx.answerCbQuery();
  const projs = db.get("projects").value();
  let txt = `📁 LOYIHALAR\n${"─".repeat(22)}\n`;
  if (!projs.length) txt += `Loyiha yo'q.\n/project Loyiha nomi`;
  else projs.forEach((p,i) => {
    const pct = p.tasks ? Math.round((p.done/p.tasks)*100) : 0;
    const bar = "█".repeat(Math.round(pct/10)) + "░".repeat(10-Math.round(pct/10));
    txt += `\n${i+1}. ${p.name}\n   [${bar}] ${pct}%\n`;
  });
  ctx.editMessageText(txt, backBtn());
});
bot.command("project", ctx => {
  const name = ctx.message.text.split(" ").slice(1).join(" ").trim();
  if (!name) return ctx.reply("Format: /project Loyiha nomi");
  db.get("projects").push({ id:Date.now(), name, tasks:0, done:0, createdAt:new Date().toISOString() }).write();
  ctx.reply(`📁 Qo'shildi: ${name}`);
});

// ============================================================
//  🔥 STREAK
// ============================================================
bot.action("streak", ctx => {
  ctx.answerCbQuery();
  const s = db.get("streak").value();
  const emoji = s.count>=30?"🏆":s.count>=14?"🥇":s.count>=7?"🥈":s.count>=3?"🥉":"🌱";
  const tasks = db.get("tasks").filter(t => t.date===today()).value();
  const todayExp = db.get("expenses").filter(e => e.date.startsWith(today())).value().length > 0;
  ctx.editMessageText(
    `${emoji} STREAK\n${"─".repeat(22)}\n\n`+
    `🔥 Streak: ${s.count} kun\n`+
    `📅 Oxirgi: ${s.lastDate||"—"}\n\n`+
    `Bugun:\n`+
    `📋 Vazifalar: ${tasks.filter(t=>t.done).length}/${tasks.length}\n`+
    `💰 Xarajat kiritildi: ${todayExp?"✅":"❌"}\n\n`+
    `Maqsadlar:\n🌱→🥉 3 kun → 🥈 7 → 🥇 14 → 🏆 30`,
    backBtn()
  );
});

// ============================================================
//  ⚙️ BUYRUQLAR
// ============================================================
bot.action("commands", ctx => {
  ctx.answerCbQuery();
  ctx.editMessageText(
    `⚙️ BARCHA BUYRUQLAR\n${"─".repeat(22)}\n\n`+
    `💰 MOLIYA:\n`+
    `/add 50000 stipendiya\n`+
    `/spend 8000 food tushlik\n`+
    `/f 5000    🍔 Ovqat\n`+
    `/t 1500    🚌 Transport\n`+
    `/c 3000    ☕ Kafe\n`+
    `/e 20000   📚 Ta'lim\n\n`+
    `📋 VAZIFALAR:\n`+
    `/task Vazifa nomi\n\n`+
    `📁 LOYIHALAR:\n`+
    `/project Loyiha nomi\n\n`+
    `🤖 AI:\n`+
    `/ai Savolingiz\n`+
    `/clear — suhbat tarixini tozalash\n\n`+
    `/menu — asosiy menyu`,
    backBtn()
  );
});

// ============================================================
//  MATN HANDLERI
// ============================================================
bot.on("text", async ctx => {
  if (ctx.from.id !== ADMIN_ID) return;
  const text = ctx.message.text.trim();
  if (text.startsWith("/")) return;

  // Vazifa rejimi
  if (uMode[ctx.from.id]==="task") {
    db.get("tasks").push({ id:Date.now(), text, done:false, date:today() }).write();
    uMode[ctx.from.id] = null;
    return ctx.reply(`✅ Qo'shildi: ${text}`);
  }
  // Kod tahlil rejimi
  if (uMode[ctx.from.id]==="code") {
    const wait = await ctx.reply("💻 Tahlil qilinmoqda...");
    try {
      const lang = text.match(/^\/\/\s*(\w+)|^#\s*(\w+)/)?.[1] || "";
      const res = await analyzeCode(text, lang);
      await bot.telegram.deleteMessage(ctx.chat.id, wait.message_id).catch(()=>{});
      ctx.reply(`💻 KOD TAHLILI\n${"─".repeat(22)}\n\n${res}`);
    } catch { ctx.reply("❌ API kalitni tekshiring."); }
    return;
  }
  // AI chat (default — har qanday matn)
  if (text.length >= 2) {
    const wait = await ctx.reply("🤔 O'ylamoqda...");
    try {
      const ans = await chatWithClaude(ctx.from.id, text);
      await bot.telegram.deleteMessage(ctx.chat.id, wait.message_id).catch(()=>{});
      ctx.reply(ans);
    } catch { ctx.reply("❌ AI bilan ulanib bo'lmadi."); }
  }
});

// FAYL HANDLERI
bot.on("document", async ctx => {
  if (ctx.from.id !== ADMIN_ID) return;
  const file = ctx.message.document, name = file.file_name||"";
  const codeExts = [".js",".ts",".py",".java",".cpp",".c",".go",".rs",".html",".css",".json",".md",".jsx",".tsx"];
  const ext = name.slice(name.lastIndexOf("."));
  if (!codeExts.includes(ext)) return ctx.reply("📎 Faqat kod fayllari (.js .py .ts ...)");
  const msg = await ctx.reply(`📥 ${name} yuklanmoqda...`);
  try {
    const link = await bot.telegram.getFileLink(file.file_id);
    const code = await new Promise((res,rej) => {
      const url = new URL(link.href);
      https.get({hostname:url.hostname,path:url.pathname},r=>{
        let d=""; r.on("data",c=>d+=c); r.on("end",()=>res(d));
      }).on("error",rej);
    });
    await bot.telegram.deleteMessage(ctx.chat.id, msg.message_id).catch(()=>{});
    const wait = await ctx.reply(`💻 ${name} tahlil qilinmoqda...`);
    const result = await analyzeCode(code.slice(0,3000), ext.replace(".",""));
    await bot.telegram.deleteMessage(ctx.chat.id, wait.message_id).catch(()=>{});
    ctx.reply(`💻 ${name}\n${"─".repeat(22)}\n\n${result}`);
  } catch(e) { ctx.reply("❌ Xato: "+e.message); }
});

// ============================================================
//  ⏰ REMINDER CRON (Seoul vaqti = UTC+9)
//  Cron: "min soat * * kun" | 0=Yak 1=Du 2=Se 3=Cho 4=Pa 5=Ju 6=Sha
// ============================================================
const TZ = { timezone:"Asia/Seoul" };
const send = msg => bot.telegram.sendMessage(ADMIN_ID, msg);

// ════════════════════════════════════
//  📚 O'QISH KUNLARI: Dushanba(1), Seshanba(2), Payshanba(4)
// ════════════════════════════════════

// 05:30 — Ertalab boshlash (o'qish kunlari)
cron.schedule("30 5 * * 1,2,4", () => send(
`🌅 ERTALAB! O'QISH KUNI

📖 05:30 Uni tayyorgarlik (30 min)
🇰🇷 06:00 Koreys tili (20 min)
📕 06:20 Kitob (10 min)

💪 Bugun ham kuchli bo'l!`
), TZ);

// 08:50 — Universitetga ketish (o'qish kunlari)
cron.schedule("50 8 * * 1,2,4", () => send(
`🏫 09:00 — UNIVERSITET BOSHLANMOQDA!

🎒 Sumkani tekshir
📓 Daftarlar bor?
⏰ Kech qolma!`
), TZ);

// 12:00 — Tushlik + xarajat yoz (o'qish kunlari)
cron.schedule("0 12 * * 1,2,4", () => send(
`🍱 TUSHLIK VAQTI

Ovqatdan keyin yozishni unutma:
/f 8000 tushlik

📊 Bugungi xarajatlar: /menu → Hisobot`
), TZ);

// 15:30 — Uni tugadi (o'qish kunlari)
cron.schedule("30 15 * * 1,2,4", () => send(
`🎓 UNIVERSITET TUGADI!

📘 16:00 — Dars takrorlash (90 min)
🇰🇷 17:30 — Koreys amaliyot (60 min)

15 daqiqa dam ol, keyin ishga! ☕`
), TZ);

// 17:30 — Koreys vaqti (o'qish kunlari)
cron.schedule("30 17 * * 1,2,4", () => send(
`🇰🇷 KOREYS TILI VAQTI!

오늘도 화이팅! 💪

• 10 ta yangi so'z
• Grammatika amaliyot
• Audio tinglash (15 min)`
), TZ);

// 21:00 — Kun yakuni (o'qish kunlari)
cron.schedule("0 21 * * 1,2,4", async () => {
  const id = String(ADMIN_ID), u = getUser(id);
  const exps = db.get("expenses").filter(e=>e.user===id&&e.date.startsWith(today())).value();
  const total = exps.reduce((s,e)=>s+e.amount,0);
  const tasks = db.get("tasks").filter(t=>t.date===today()).value();
  const s = db.get("streak").value();
  send(
`🌙 KUN YAKUNI — O'QISH KUNI
${"─".repeat(25)}
📋 Vazifalar: ${tasks.filter(t=>t.done).length}/${tasks.length} ✅
💰 Bugun: ${fmt(total)} KRW
💵 Balans: ${fmt(u.balance)} KRW
🔥 Streak: ${s.count} kun

22:00 Kun yozuvi 📔
22:30 Engil o'qish 📕
23:00 Uxlash 😴`
  );
}, TZ);

// ════════════════════════════════════
//  💼 ISH KUNLARI: Chorshanba(3), Juma(5)
// ════════════════════════════════════

// 06:00 — Ish ertalab (ish kunlari)
cron.schedule("0 6 * * 3,5", () => send(
`💼 ISH KUNI ERTALABI!

🧘 06:00 Tayyorgarlik
🇰🇷 06:30 Koreys tili (20 min)
🚌 07:30 Ishga yo'l

⏰ 08:00 — ISH BOSHLANADI (1-smena)`
), TZ);

// 07:45 — Ishga ketish eslatmasi (ish kunlari)
cron.schedule("45 7 * * 3,5", () => send(
`🚌 07:45 — ISHGA VAQT!

⏰ 08:00 1-smena boshlanadi
🎒 Hamma narsani oldingmi?`
), TZ);

// 10:00 — Ish orasida xarajat (ish kunlari)
cron.schedule("0 10 * * 3,5", () => send(
`☕ ISH ORASIDA PAUZA

Xarajat bo'lsa yozib qo'y:
/f 3000 nonushta
/c 2500 kafe

💪 Yaxshi ketmoqda, davom et!`
), TZ);

// 12:00 — 1-smena tugadi (ish kunlari)
cron.schedule("0 12 * * 3,5", () => send(
`✅ 1-SMENA TUGADI! (08:00–12:00)

🍱 12:00–13:00 Tushlik
😴 13:00–14:00 Dam / Nap
📚 14:00–15:30 O'qish / Kitob
🇰🇷 15:30–16:00 Koreys

⏰ 16:00 — 2-SMENA BOSHLANADI`
), TZ);

// 12:30 — Tushlik xarajat (ish kunlari)
cron.schedule("30 12 * * 3,5", () => send(
`🍜 Tushlik xarajatini yoz:
/f 8000 tushlik`
), TZ);

// 15:50 — 2-smena tayyor (ish kunlari)
cron.schedule("50 15 * * 3,5", () => send(
`⚡ 16:00 — 2-SMENA BOSHLANMOQDA!

💼 Tayyor bo'l!
⏰ 16:00 – 21:00 (5 soat)

Kuchingni to'pla! 💪`
), TZ);

// 21:00 — 2-smena tugadi (ish kunlari)
cron.schedule("0 21 * * 3,5", async () => {
  const id = String(ADMIN_ID), u = getUser(id);
  const exps = db.get("expenses").filter(e=>e.user===id&&e.date.startsWith(today())).value();
  const total = exps.reduce((s,e)=>s+e.amount,0);
  const s = db.get("streak").value();
  send(
`✅ ISH KUNI TUGADI!
${"─".repeat(25)}
💼 08:00–12:00 ✅
💼 16:00–21:00 ✅

💰 Bugun sarflandi: ${fmt(total)} KRW
💵 Balans: ${fmt(u.balance)} KRW
🔥 Streak: ${s.count} kun

21:30 Kechki ovqat 🍜
22:00 Kun xulosasi 📋
23:00 Uxlash 😴

Zo'r ish kuni o'tdi! 🎉`
  );
}, TZ);

// ════════════════════════════════════
//  🌿 DAM OLISH: Shanba(6), Yakshanba(0)
// ════════════════════════════════════

// 09:00 — Dam olish kuni ertalabi
cron.schedule("0 9 * * 6,0", () => send(
`🌿 DAM OLISH KUNI! XUSH KELIBSIZ 🎉

Bugun uchun tavsiya:
☕ 09:00 Sekin boshlanish
🇰🇷 10:00 Koreys tili (o'z xohishingiz bilan)
🗺 12:00+ Sayohat / Ko'ngilochar / Dam

💡 Bu kun siz uchun — rohatlaning!`
), TZ);

// 14:00 — Travel/aktivlik vaqti (shanba)
cron.schedule("0 14 * * 6", () => send(
`🗺 SHANBA SAYOHAT VAQTI!

Korea bo'ylab kashf qiling 🇰🇷
📸 Chiroyli joylarni suratga oling
🍜 Yangi taom sinab ko'ring

Xarajatni yozishni unutmang:
/t 3000 metro
/f 15000 restoran`
), TZ);

// 14:00 — Yakshanba dam (yakshanba)
cron.schedule("0 14 * * 0", () => send(
`☀️ YAKSHANBA KECHASI

😴 To'liq dam oling
📺 Kino / Seriallar
📕 Kitob o'qish
🇰🇷 Koreys kontent (film, musiqa)

Ertaga dushanba — tayyor bo'ling! 💪`
), TZ);

// 18:00 — Haftalik takrorlash (SHANBA)
cron.schedule("0 18 * * 6", () => send(
`📝 HAFTALIK TAKRORLASH (Shanba)

Bu hafta nima o'rgandim?
• Koreys tili: yangi so'zlar?
• Universitet: muhim mavzular?
• Ish: yangi tajriba?
• Kitob: qancha o'qidim?

Bir kichik yozuv yoz 📔`
), TZ);

// 20:00 — Haftalik moliyaviy hisobot (SHANBA)
cron.schedule("0 20 * * 6", async () => {
  const id = String(ADMIN_ID), u = getUser(id);
  const exps = weekExp(id), total = exps.reduce((s,e)=>s+e.amount,0), cats = byCat(exps);
  let txt = `📊 HAFTALIK HISOBOT\n${"─".repeat(25)}\n\n💸 Jami sarflandi: ${fmt(total)} KRW\n💵 Balans: ${fmt(u.balance)} KRW\n\n`;
  if (Object.keys(cats).length) {
    txt += "Kategoriyalar:\n";
    Object.entries(cats).sort((a,b)=>b[1]-a[1]).forEach(([cat,amt])=>{
      txt += `  ${catEmoji(cat)}: ${fmt(amt)} KRW\n`;
    });
  }
  const s = db.get("streak").value();
  txt += `\n🔥 Streak: ${s.count} kun\n\nKelasi hafta ham muvaffaq! 🎯`;
  send(txt);
}, TZ);

// 21:00 — Kelasi hafta rejasi (YAKSHANBA)
cron.schedule("0 21 * * 0", () => send(
`🗓 KELASI HAFTA REJASI

📚 Dushanba  — O'qish kuni
📚 Seshanba  — O'qish kuni
💼 Chorshanba — Ish kuni (08-12, 16-21)
📚 Payshanba — O'qish kuni
💼 Juma       — Ish kuni (08-12, 16-21)
🌿 Shanba     — Dam / Travel
🌿 Yakshanba  — Dam / Travel

3 ta maqsad yoz bu hafta uchun:
1. ...
2. ...
3. ...

💪 Tayyor bo'l — ertaga dushanba!`
), TZ);

// ════════════════════════════════════
//  🔔 UMUMIY (Har kuni)
// ════════════════════════════════════

// 23:00 — Uxlash vaqti (Har kuni)
cron.schedule("0 23 * * *", () => send(
`😴 UXLASH VAQTI — 23:00

Telefon yoq 📵
Ertangi kun yanada yaxshi bo'lsin 🌟

Yaxshi tun! 🌙`
), TZ);

// ============================================================
//  LAUNCH
// ============================================================
bot.launch();
console.log("✅ AI Assistant Bot ishga tushdi!");
console.log("📅 Jadval: Du/Se/Pa=O'qish | Cho/Ju=Ish | Sha/Yak=Dam");
console.log("⚠️  CLAUDE_KEY ni console.anthropic.com dan olib o'rnating!");

process.once("SIGINT",  () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));