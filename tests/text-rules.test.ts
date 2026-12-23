import { describe, expect, it } from 'vitest'
import { polishWithRules } from '../src/main/llm/rules'

const clean = (s: string, dictionary: string[] = []): string => polishWithRules(s, { style: 'clean', dictionary })
const all = (rows: [string, string][]): void => { for (const [raw, want] of rows) expect.soft(clean(raw), raw).toBe(want) }

describe('rules', () => {
  it('removes fillers and nothing else', () => all([
    ['um so I think we should uh ship it today', 'So I think we should ship it today.'],
    ['Um, I think, uh, we should go.', 'I think we should go.'],
    ['Yes, um, we can do that.', 'Yes, we can do that.'],
    ['We finished it. Um, the next step is testing.', 'We finished it. The next step is testing.'],
    ['It was, you know, really good.', 'It was really good.'],
    ['Do you know where the ER is?', 'Do you know where the ER is?'],
    ['I like it, I mean it.', 'I like it, I mean it.'],
    ['Uh-huh, that works for me.', 'Uh-huh, that works for me.']
  ]))

  it('removes stumbles, keeps meant repetition', () => all([
    ['I I think the the plan works for us', 'I think the plan works for us.'],
    ['we need to we need to call them today', 'We need to call them today.'],
    ['I know that that is very very important.', 'I know that that is very very important.'],
    ['She had had enough of it.', 'She had had enough of it.'],
    ['No no no, that is wrong.', 'No no no, that is wrong.']
  ]))

  it('applies clear self-corrections', () => all([
    ["Let's meet at 2, actually 3.", "Let's meet at 3."],
    ["let's meet at 2 actually 3 for the review", "Let's meet at 3 for the review."],
    ["let's meet at two, no wait, three tomorrow", "Let's meet at three tomorrow."],
    ['Meet at 2 pm, actually 3.', 'Meet at 3 pm.'],
    ['Send it on Monday, sorry, Tuesday.', 'Send it on Tuesday.'],
    ['Come at 2, actually 3, no wait, 4.', 'Come at 4.'],
    ['Send it to Bob, no wait, send it to Alice.', 'Send it to Alice.'],
    ['we have 1,200 no wait 1,300 seats in the hall', 'We have 1,300 seats in the hall.'],
    ['It costs $20, I mean $30.', 'It costs $30.']
  ]))

  it('leaves everything that only looks like a correction', () => all([
    ['I actually like it.', 'I actually like it.'],
    ['We had 10 people, actually 3 were late.', 'We had 10 people, actually 3 were late.'],
    ['There is no wait at the clinic.', 'There is no wait at the clinic.'],
    ['We invited 20 people, no 5 of them came.', 'We invited 20 people, no 5 of them came.'],
    ['I waited from 2, actually 3 hours in total.', 'I waited from 2, actually 3 hours in total.'],
    ['The answer is no. sam knows why.', 'The answer is no. Sam knows why.'],
    ['Pick 2, no 3 is too many.', 'Pick 2, no 3 is too many.'],
    ['I will go to Paris on Friday, or rather I hope to.', 'I will go to Paris on Friday, or rather I hope to.'],
    ['I went with Tom, I mean he asked me to.', 'I went with Tom, I mean he asked me to.'],
    ['Please scratch that itch for me.', 'Please scratch that itch for me.'],
    ['We have two weeks, actually three weeks.', 'We have three weeks.'],
    ['We have 2 dogs, actually 3 cats too.', 'We have 2 dogs, actually 3 cats too.'],
    ['The rate went from 5 to 10, sorry, 12 percent.', 'The rate went from 5 to 12 percent.'],
    ['Actually, Monday works for me.', 'Actually, Monday works for me.'],
    ['Is it Monday or Tuesday?', 'Is it Monday or Tuesday?'],
    ['I called Bob. Sorry, Alice is not here.', 'I called Bob. Sorry, Alice is not here.']
  ]))

  it('writes spoken punctuation and lines', () => all([
    ['hello Sam comma new line thanks for the notes period new paragraph see you soon', 'Hello Sam,\nThanks for the notes.\n\nSee you soon'],
    ['are you coming question mark', 'Are you coming?'],
    ['We need a new line of products.', 'We need a new line of products.'],
    ['The trial period is over.', 'The trial period is over.'],
    ['He came to a full stop at the light.', 'He came to a full stop at the light.'],
    ['She has colon cancer.', 'She has colon cancer.']
  ]))

  it('makes lists', () => all([
    ['We need number one milk number two eggs number three bread', 'We need:\n1. Milk\n2. Eggs\n3. Bread'],
    ['First, call Sam. Second, send the invoice. Third, book the room.', '1. Call Sam\n2. Send the invoice\n3. Book the room'],
    ['My first job was in the second building on third street.', 'My first job was in the second building on third street.'],
    ['One of the two teams won.', 'One of the two teams won.']
  ]))

  it('spells dictionary words', () => {
    expect(clean('ask asha verma about the git hub page today', ['Asha Verma', 'GitHub'])).toBe('Ask Asha Verma about the GitHub page today.')
    expect(clean('I will slack you the notes', ['Slack', 'Will'])).toBe('I will slack you the notes.')
    expect(clean('mail me at sam@github.com please now', ['GitHub'])).toContain('sam@github.com')
  })

  it('has four styles', () => {
    const raw = "um yeah I'm gonna send it"
    expect(polishWithRules(raw, { style: 'verbatim' })).toBe(raw)
    expect(polishWithRules(raw, { style: 'clean' })).toBe("Yeah I'm gonna send it.")
    expect(polishWithRules(raw, { style: 'formal' })).toBe('Yes I am going to send it.')
    expect(polishWithRules("um I'll be there soon.", { style: 'casual' })).toBe("I'll be there soon")
  })

  it('leaves other languages and odd input alone', () => {
    expect(clean('Wir treffen uns um 3 und er kommt mit.')).toBe('Wir treffen uns um 3 und er kommt mit.')
    expect(clean('Eu tenho um carro e uma casa.')).toBe('Eu tenho um carro e uma casa.')
    expect(clean('   ')).toBe('')
    expect(clean('um')).toBe('')
    const t = Date.now()
    clean('so we we said, you know, at 2, actually 3 and then, um, first of all that is fine. '.repeat(600))
    expect(Date.now() - t).toBeLessThan(1500)
  })
})
