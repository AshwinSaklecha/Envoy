import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correctBrandNames } from '../src/voice/transcript.js';

test('repairs the non-word mishearings of Zepto seen on live calls', () => {
  assert.equal(correctBrandNames('I want to open Depto'), 'I want to open Zepto');
  assert.equal(correctBrandNames('order from Jepto please'), 'order from Zepto please');
  assert.equal(correctBrandNames('open Zepta'), 'open Zepto');
  assert.equal(correctBrandNames('open Xepto'), 'open Zepto');
  // Trailing-p variants heard on live calls.
  assert.equal(correctBrandNames('groceries on Zaptop'), 'groceries on Zepto');
  assert.equal(correctBrandNames('open Deptop'), 'open Zepto');
});

test('repairs Blinkit spellings', () => {
  assert.equal(correctBrandNames('open Blinket'), 'open Blinkit');
  assert.equal(correctBrandNames('use blinkitt'), 'use Blinkit');
});

test('is case-insensitive but emits the canonical brand casing', () => {
  assert.equal(correctBrandNames('open DEPTO now'), 'open Zepto now');
  assert.equal(correctBrandNames('open depto now'), 'open Zepto now');
});

test('leaves a correctly transcribed brand untouched', () => {
  assert.equal(correctBrandNames('open Zepto'), 'open Zepto');
  assert.equal(correctBrandNames('open Blinkit'), 'open Blinkit');
});

test('does not rewrite real English words that merely sound similar', () => {
  // "September" and "lay" are handled by the system prompt with context, not
  // by blind substitution, so genuine uses survive.
  assert.equal(correctBrandNames('my birthday is in September'), 'my birthday is in September');
  assert.equal(correctBrandNames('lay it down'), 'lay it down');
});

test('only matches whole words', () => {
  assert.equal(correctBrandNames('adepto is not a brand'), 'adepto is not a brand');
  assert.equal(correctBrandNames('deptos'), 'deptos');
});

test('repairs the Lays mishearing seen on the live call', () => {
  // Live call: "Can you search for Lays" came back as "Can you Sir Four Allez".
  assert.equal(correctBrandNames('Can you Sir Four Allez'), 'Can you Sir Four Lays');
  assert.equal(correctBrandNames('order alez chips'), 'order Lays chips');
});

test('repairs snack and drink brand mishearings', () => {
  assert.equal(correctBrandNames('two packets of Maggie'), 'two packets of Maggi');
  assert.equal(correctBrandNames('add magi noodles'), 'add Maggi noodles');
  assert.equal(correctBrandNames('one litre Amool milk'), 'one litre Amul milk');
  assert.equal(correctBrandNames('get me Kurkuray'), 'get me Kurkure');
  assert.equal(correctBrandNames('kur kure please'), 'Kurkure please');
  assert.equal(correctBrandNames('Britania biscuits'), 'Britannia biscuits');
  assert.equal(correctBrandNames('a bottle of Bislery'), 'a bottle of Bisleri');
  assert.equal(correctBrandNames('Pepsee please'), 'Pepsi please');
  assert.equal(correctBrandNames('one koke'), 'one Coke');
  assert.equal(correctBrandNames('Halidram namkeen'), 'Haldiram namkeen');
  assert.equal(correctBrandNames("Haldiram's bhujia"), 'Haldiram bhujia');
  assert.equal(correctBrandNames('Thatha salt'), 'Tata salt');
  assert.equal(correctBrandNames('a pack of oriyo'), 'a pack of Oreo');
  assert.equal(correctBrandNames('bhingo chips'), 'Bingo chips');
});

test('repairs multi-word product names before the loose nouns run', () => {
  assert.equal(correctBrandNames('one diary milk'), 'one Dairy Milk');
  assert.equal(correctBrandNames('a derry melk bar'), 'a Dairy Milk bar');
  assert.equal(correctBrandNames('two koka kola'), 'two Coca Cola');
  assert.equal(correctBrandNames('coke a cola please'), 'Coca Cola please');
  assert.equal(correctBrandNames('parle gee biscuits'), 'Parle-G biscuits');
});

test('repairs loose grocery nouns', () => {
  assert.equal(correctBrandNames('one packet melk'), 'one packet milk');
  assert.equal(correctBrandNames('a dozen eggz'), 'a dozen eggs');
  assert.equal(correctBrandNames('two kilo onian'), 'two kilo onion');
  assert.equal(correctBrandNames('half kilo tamato'), 'half kilo tomato');
  assert.equal(correctBrandNames('bananna please'), 'banana please');
  assert.equal(correctBrandNames('200 gram panir'), '200 gram paneer');
  assert.equal(correctBrandNames('some budder'), 'some butter');
  assert.equal(correctBrandNames('a packet of cheeps'), 'a packet of chips');
});

test('does not rewrite ordinary English that merely sounds like an order', () => {
  // The live-call failure phrase, spoken normally, must survive intact.
  assert.equal(correctBrandNames('Can you search for four items'), 'Can you search for four items');
  assert.equal(correctBrandNames('sir, can you search for it'), 'sir, can you search for it');
  assert.equal(correctBrandNames('he lays the table'), 'he lays the table');
  assert.equal(correctBrandNames('I will cook dinner'), 'I will cook dinner');
  assert.equal(correctBrandNames('search on Bing or Google'), 'search on Bing or Google');
  assert.equal(correctBrandNames('that is part of the parley'), 'that is part of the parley');
  assert.equal(correctBrandNames('I wrote it in my diary'), 'I wrote it in my diary');
  assert.equal(correctBrandNames('pay by card at the union'), 'pay by card at the union');
  assert.equal(correctBrandNames('two ships had bred a batter'), 'two ships had bred a batter');
});

test('leaves correctly transcribed grocery brands untouched', () => {
  assert.equal(correctBrandNames('one Lays and one Coke'), 'one Lays and one Coke');
  assert.equal(correctBrandNames('Maggi, Amul butter, bread and milk'), 'Maggi, Amul butter, bread and milk');
  assert.equal(correctBrandNames('Kurkure, Bisleri, Pepsi, Oreo'), 'Kurkure, Bisleri, Pepsi, Oreo');
});

test('handles empty and non-string input safely', () => {
  assert.equal(correctBrandNames(''), '');
  assert.equal(correctBrandNames(null), null);
  assert.equal(correctBrandNames(undefined), undefined);
});
