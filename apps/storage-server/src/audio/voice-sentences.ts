/**
 * What the PC reads to try a voice: the test of a new model (one sentence, the first of the
 * Universal Declaration of Human Rights, in each language a model can be added for) and the sample
 * of "Describe a voice" (neutral narration of about 20 s, for each language with voices).
 */
export const TEST_SENTENCES: Readonly<Record<string, string>> = {
  ja: 'すべての人間は、生まれながらにして自由であり、かつ、尊厳と権利とについて平等である。',
  en: 'All human beings are born free and equal in dignity and rights.',
  ar: 'يولد جميع الناس أحرارًا متساوين في الكرامة والحقوق.',
  bg: 'Всички хора се раждат свободни и равни по достойнство и права.',
  cs: 'Všichni lidé rodí se svobodní a sobě rovní co do důstojnosti a práv.',
  da: 'Alle mennesker er født frie og lige i værdighed og rettigheder.',
  de: 'Alle Menschen sind frei und gleich an Würde und Rechten geboren.',
  el: 'Όλοι οι άνθρωποι γεννιούνται ελεύθεροι και ίσοι στην αξιοπρέπεια και τα δικαιώματα.',
  es: 'Todos los seres humanos nacen libres e iguales en dignidad y derechos.',
  fa: 'تمام افراد بشر آزاد به دنیا می‌آیند و از لحاظ حیثیت و حقوق با هم برابرند.',
  fi: 'Kaikki ihmiset syntyvät vapaina ja tasavertaisina arvoltaan ja oikeuksiltaan.',
  fr: 'Tous les êtres humains naissent libres et égaux en dignité et en droits.',
  he: 'כל בני האדם נולדו בני חורין ושווים בערכם ובזכויותיהם.',
  hi: 'सभी मनुष्यों को गौरव और अधिकारों के मामले में जन्मजात स्वतन्त्रता और समानता प्राप्त है।',
  hr: 'Sva ljudska bića rađaju se slobodna i jednaka u dostojanstvu i pravima.',
  hu: 'Minden emberi lény szabadon születik és egyenlő méltósága és joga van.',
  id: 'Semua orang dilahirkan merdeka dan mempunyai martabat dan hak-hak yang sama.',
  it: 'Tutti gli esseri umani nascono liberi ed eguali in dignità e diritti.',
  km: 'មនុស្សទាំងអស់ កើតមកមានសេរីភាព និងសមភាព ក្នុងផ្នែកសេចក្ដីថ្លៃថ្នូរ និងសិទ្ធិ។',
  ko: '모든 인간은 태어날 때부터 자유로우며 그 존엄과 권리에 있어 동등하다.',
  lo: 'ມະນຸດທຸກຄົນເກີດມາມີກຽດສັກສີ, ສິດທິ, ເສລີພາບ ແລະ ຄວາມສະເໝີພາບເທົ່າທຽມກັນ.',
  mk: 'Сите човечки суштества се раѓаат слободни и еднакви по достоинство и права.',
  ms: 'Semua manusia dilahirkan bebas dan samarata dari segi kemuliaan dan hak-hak.',
  my: 'လူတိုင်းသည် တူညီ လွတ်လပ်သော ဂုဏ်သိက္ခာဖြင့် လည်းကောင်း၊ တူညီလွတ်လပ်သော အခွင့်အရေးများဖြင့် လည်းကောင်း၊ မွေးဖွားလာသူများ ဖြစ်သည်။',
  nl: 'Alle mensen worden vrij en gelijk in waardigheid en rechten geboren.',
  no: 'Alle mennesker er født frie og med samme menneskeverd og menneskerettigheter.',
  pl: 'Wszyscy ludzie rodzą się wolni i równi pod względem swej godności i swych praw.',
  pt: 'Todos os seres humanos nascem livres e iguais em dignidade e em direitos.',
  ro: 'Toate ființele umane se nasc libere și egale în demnitate și în drepturi.',
  ru: 'Все люди рождаются свободными и равными в своём достоинстве и правах.',
  sk: 'Všetci ľudia sa rodia slobodní a sebe rovní, čo sa týka ich dôstojnosti a práv.',
  sr: 'Сва људска бића рађају се слободна и једнака у достојанству и правима.',
  sv: 'Alla människor är födda fria och lika i värde och rättigheter.',
  sw: 'Watu wote wamezaliwa huru, hadhi na haki zao ni sawa.',
  th: 'มนุษย์ทั้งหลายเกิดมามีอิสระและเสมอภาคกันในเกียรติศักดิ์และสิทธิ',
  tl: 'Ang lahat ng tao ay isinilang na malaya at pantay-pantay sa karangalan at mga karapatan.',
  tr: 'Bütün insanlar hür, haysiyet ve haklar bakımından eşit doğarlar.',
  uk: 'Всі люди народжуються вільними і рівними у своїй гідності та правах.',
  vi: 'Tất cả mọi người sinh ra đều được tự do và bình đẳng về nhân phẩm và quyền lợi.',
  yue: '人人生而自由，在尊嚴和權利上一律平等。',
  zh: '人人生而自由，在尊严和权利上一律平等。',
};

export const VOICE_SAMPLE_TEXTS: Readonly<Record<string, string>> = {
  ja:
    'こんばんは。今夜も、一冊の本をゆっくりと読んでいきます。' +
    '静かな部屋で、温かいお茶でも飲みながら、どうぞ楽な姿勢でお聴きください。' +
    '物語の中の人たちが、それぞれの思いを抱えて、少しずつ動き出します。' +
    'それでは、最初のページを開きましょう。',
  en:
    'Good evening. Tonight we open a new book together, slowly and without any hurry. ' +
    'Find a quiet place, make yourself comfortable, and let the day go for a while. ' +
    'The people in this story each carry something with them, and little by little they begin to move. ' +
    'So let us turn to the first page, and see where it takes us.',
};
