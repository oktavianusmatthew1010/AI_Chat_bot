import { describe, it, expect } from 'vitest';
import { asksBrandName, brandNameReply, asksBrandUrl } from '../../src/pipeline/stages/conversation.js';

describe('asksBrandName', () => {
  it.each([
    'what is the company name', 'what is the company name?', "what's your company name", 'company name?', 'what site is this?',
    'what is the name of this website', 'what brand is this', 'ano pangalan ng site nyo?', 'ano po ang pangalan ng company',
    'anong company ito', 'may I know the company name',
    'what is company nam', 'what is company nam?', 'whats the company nme', 'company nam?', 'whats company?', 'which company is this', 'wat is ur site name',
  ])('%s → brand name', (t) => expect(asksBrandName(t)).toBe(true));
  it.each([
    'what is your name', 'what is your site link?', 'what is the website url', 'how to download the app',
    'is this site legit?', 'what is my username', 'ano pangalan mo', 'what is my name', 'what app should i download',
  ])('%s → not', (t) => expect(asksBrandName(t)).toBe(false));
});

describe('brandNameReply', () => {
  it('shows the brand\'s own link', () => {
    expect(brandNameReply('en', 'BayPH', 'https://www.bayphv1.com/')).toBe("You're chatting with BayPH Support 😊 Here's our official website: https://www.bayphv1.com/ How can I help you today?");
    expect(brandNameReply('tl', 'Winmaya', 'https://www.winmayav3.net/')).toContain('https://www.winmayav3.net/');
  });
  it('never shows another brand\'s link, or a missing one', () => {
    expect(brandNameReply('en', 'Acemaya', 'https://www.yesphv1.com/')).toBe("You're chatting with Acemaya Support 😊 How can I help you today?");
    expect(brandNameReply('en', 'C9', null)).toBe("You're chatting with C9 Support 😊 How can I help you today?");
  });
});

describe('asksBrandUrl', () => {
  it.each(['company url', 'company url?', 'company link', "what is your site url", 'official website?', 'url?', 'website', 'url ng site nyo', 'link of the company', "what's the company website", 'what is the url', "i'm not asking about url for download, i need you give me what is the url", 'give me the url', 'i need the link', 'ano ang link'])
    ('%s → url', (t) => expect(asksBrandUrl(t)).toBe(true));
  it.each(['register link', 'download link for android', 'referral link', 'how to deposit', 'what is your name', 'promo link', 'what is your facebook page link', 'give me the download link'])
    ('%s → not', (t) => expect(asksBrandUrl(t)).toBe(false));
});
