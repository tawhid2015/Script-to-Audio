import type { NarrationStyleId, VoiceOption } from "../types";

export const VOICE_OPTIONS: VoiceOption[] = [
  {
    id: "Kore",
    label: "Kore",
    gender: "Female",
    tone: "Warm, balanced & serene",
    recommendedFor: "Audiobooks & long essays",
  },
  {
    id: "Charon",
    label: "Charon",
    gender: "Male",
    tone: "Deep, calm & authoritative",
    recommendedFor: "Documentaries & history",
  },
  {
    id: "Aoede",
    label: "Aoede",
    gender: "Female",
    tone: "Clear, melodic & expressive",
    recommendedFor: "Literary stories & podcasts",
  },
  {
    id: "Orus",
    label: "Orus",
    gender: "Male",
    tone: "Rich, steady & resonant",
    recommendedFor: "News & commentary",
  },
  {
    id: "Puck",
    label: "Puck",
    gender: "Male",
    tone: "Lively, natural & conversational",
    recommendedFor: "Talks & explainers",
  },
  {
    id: "Zephyr",
    label: "Zephyr",
    gender: "Female",
    tone: "Bright, crisp & approachable",
    recommendedFor: "Articles & tutorials",
  },
  {
    id: "Leda",
    label: "Leda",
    gender: "Female",
    tone: "Soft, reflective & gentle",
    recommendedFor: "Poetry & bedtime reading",
  },
  {
    id: "Fenrir",
    label: "Fenrir",
    gender: "Male",
    tone: "Bold, crisp & dramatic",
    recommendedFor: "Narrative thrillers",
  },
];

export const NARRATION_STYLES: Array<{
  id: NarrationStyleId;
  label: string;
  description: string;
}> = [
  {
    id: "documentary",
    label: "Documentary",
    description: "Unhurried, warm narrator with natural breath pauses",
  },
  {
    id: "audiobook",
    label: "Audiobook",
    description: "Smooth, intimate storytelling for long sessions",
  },
  {
    id: "news",
    label: "Broadcast News",
    description: "Crisp articulation with steady, poised rhythm",
  },
  {
    id: "conversational",
    label: "Conversational",
    description: "Relaxed, natural everyday speaking cadence",
  },
  {
    id: "storytelling",
    label: "Literary Story",
    description: "Expressive warmth with subtle emotional shading",
  },
  {
    id: "custom",
    label: "Custom Direction",
    description: "Describe the exact pacing, emotion, and delivery",
  },
];

export const PLAYBACK_SPEEDS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export const SAMPLE_RATE = 24000;
export const PEAK_BUCKETS_PER_SEC = 25; // 40ms resolution per peak bucket (~90k buckets/hour, super fast on canvas)

export const SAMPLE_BANGLA_SCRIPT = `নদীর পাড়ে তখন বিকেলের নরম রোদ এসে পড়েছে। দূর থেকে ভেসে আসছে মাঝির গানের সুর, আর বাতাসে ভেসে বেড়াচ্ছে কাশফুলের হালকা গন্ধ। এমন নিস্তব্ধ সময়ে মানুষ নিজের ভেতরের কথাগুলো খুব পরিষ্কারভাবে শুনতে পায়।

বাংলা ভাষা কেবল যোগাযোগের মাধ্যম নয়; এটি আমাদের স্মৃতি, সংগীত ও আবেগের সবচেয়ে গভীর আশ্রয়। প্রতিটি শব্দের ভেতরে লুকিয়ে থাকে শতাব্দীর গল্প, নদীমাতৃক বাংলার মাটির গন্ধ এবং মানুষের দীর্ঘ জীবনের অভিজ্ঞতা। যখন একটি দীর্ঘ প্রবন্ধ বা গল্প স্বাভাবিক ও প্রাঞ্জল কণ্ঠে শোনা যায়, তখন তার প্রতিটি লাইন যেন চোখের সামনে জীবন্ত হয়ে ওঠে।

এই স্টুডিওতে আপনি পঁচিশ মিনিট, ত্রিশ মিনিট কিংবা এক ঘণ্টার দীর্ঘ বাংলা স্ক্রিপ্ট অনায়াসে পেস্ট করতে পারবেন অথবা ফাইল হিসেবে আপলোড করতে পারবেন। পুরো লেখাটি ছোট ছোট স্বাভাবিক অংশে ভাগ হয়ে উচ্চমানের মানবিক কণ্ঠে রূপান্তরিত হবে, যাতে কোথাও যান্ত্রিক শব্দের একঘেয়েমি অনুভূত না হয়।

অডিও তৈরি হয়ে গেলে নিচের ওয়েভফর্ম কন্ট্রোলার দিয়ে আপনি অ্যাডোবি অডিশনের মতো যেকোনো অংশে দ্রুত যেতে পারবেন। কোনো একটি নির্দিষ্ট সময়সীমা নির্বাচন করলেই উপরের স্ক্রিপ্টে সেই অংশের ঠিক কোন কোন লাইন পড়া হচ্ছে, তা স্বয়ংক্রিয়ভাবে হাইলাইট হয়ে যাবে। আবার স্ক্রিপ্টের যেকোনো লাইনে ক্লিক করলেও প্লেহেড সরাসরি সেই জায়গায় পৌঁছে যাবে।

প্রতিটি সেশন স্বয়ংক্রিয়ভাবে আপনার হিস্ট্রি লগে সংরক্ষিত থাকে। চাইলে আপনি পরে যেকোনো পুরনো স্ক্রিপ্ট ও অডিও আবার শুনতে পারবেন, অথবা প্রয়োজন না হলে শুধু লেখা, শুধু অডিও কিংবা সম্পূর্ণ সেশনটি এক ক্লিকে মুছে ফেলতে পারবেন।`;
