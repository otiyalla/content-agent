import type { DiscoveryReel } from '../../src/instagram/types';

// A discovery Reel as the planner would get it back from the model, for "What happens to your account after five
// consecutive losses?" (content/instagram/discovery-ideas.json). Every figure is worked out on the slides.
export const sampleDiscovery = (): DiscoveryReel => ({
  pillar: 'risk-math',
  topic: 'Five losses in a row at 1%, 5% and 10% risk: what is left and what it takes to recover',
  topicId: 'drawdown',
  hookType: 'question',
  slides: [
    { layout: 'cover', kicker: 'Survival maths', title: "Five losses in a row. What's **left**?", body: 'The same losing run at three risk levels.', stat: '', items: [], screen: '' },
    { layout: 'stat', kicker: '', title: 'Risking **1%** per trade', body: '10,000 x 0.99 x 0.99 x 0.99 x 0.99 x 0.99 = 9,510. Getting back needs 10,000 / 9,510 - 1 = 5.2%.', stat: '-4.9%', items: [], screen: '' },
    { layout: 'stat', kicker: '', title: 'Risking **5%** per trade', body: '10,000 x 0.95 x 0.95 x 0.95 x 0.95 x 0.95 = 7,738. Getting back needs 10,000 / 7,738 - 1 = 29.2%.', stat: '-22.6%', items: [], screen: '' },
    { layout: 'stat', kicker: '', title: 'Risking **10%** per trade', body: '10,000 x 0.9 x 0.9 x 0.9 x 0.9 x 0.9 = 5,905. Getting back needs 10,000 / 5,905 - 1 = 69.3%.', stat: '-41%', items: [], screen: '' },
    { layout: 'quote', kicker: 'The point', title: 'Losing runs are **normal**. Your size decides if you survive them.', body: 'Same trades, different damage.', stat: '', items: [], screen: '' },
    { layout: 'cta', kicker: '', title: 'Follow for more **risk maths**', body: 'One worked example at a time. No signals, no hype.', stat: '', items: [], screen: '' },
  ],
  scenes: [
    { slide: 0, say: "Five losses in a row. What's actually left of your account?", cards: [] },
    { slide: 1, say: 'Risk 1% per trade, and 10,000 becomes 9,510. You need 5.2% to get back.', cards: [] },
    { slide: 2, say: "At 5% per trade, it's 7,738. That's down 22.6%, and you need 29.2% to break even.", cards: [] },
    { slide: 3, say: "At 10%, you're left with 5,905. Down 41%, and you need 69.3% just to get back.", cards: [] },
    { slide: 4, say: "Five losses in a row happen to good traders. Your size decides whether you survive them.", cards: [] },
    { slide: 5, say: 'Follow for more risk maths like this. Educational, not financial advice.', cards: [] },
  ],
  caption:
    "Five losses in a row isn't rare. Every strategy meets one sooner or later.\n\nWhat changes is the damage. At 1% risk, the same run costs about 4.9%. At 10%, it costs 41%, and you need a 69.3% gain just to get back to where you started.\n\nThe trades were identical. Only the size was different.\n\nPick your risk per trade before the losing run arrives, not during it.\n\nFollow @zenlot_app for more Survival Maths.\n\nEducational content, not financial advice.",
  hashtags: ['forextrading', 'riskmanagement', 'forexforbeginners', 'tradingtips', 'drawdown'],
  altText: 'Cover slide reading: Five losses in a row. What is left? The same losing run at three risk levels.',
  rationale: 'Every trader has had five losses in a row, so the question stops the scroll; the three numbers give a stranger a reason to follow.',
});
