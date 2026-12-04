// Play an opening against the computer: pick an opening (and optionally one line), the computer
// plays that opening's book moves against you, explaining each one, then Stockfish takes over
// at the strength you chose once the book runs out or you leave it.
import { Chess } from 'chess.js';
import { h, fill, clear, sideName } from '../ui.js';
import { Board, START_FEN, arrow } from '../board.js';
import { getOpenings, fenKey } from '../repertoire.js';
import * as engine from '../engine.js';
import { store } from '../store.js';
import { go } from '../app.js';

export const STRENGTHS = [
  { id: 'beginner', label: 'Beginner', skill: 0, movetime: 80 },
  { id: 'casual', label: 'Casual', skill: 5, movetime: 200 },
  { id: 'club', label: 'Club player', skill: 10, movetime: 400 },
  { id: 'strong', label: 'Strong', skill: 16, movetime: 700 },
  { id: 'max', label: 'Full strength', skill: 20, movetime: 1200 },
];

// Whose opening it is: the side that plays the last move of its defining moves ("1.e4 c6" is Black's).
export function openingSide(o) {
  const plies = (o.moves || '').replace(/\d+\.(\.\.)?/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (plies.length) return plies.length % 2 ? 'w' : 'b';
  const v = o.variations.find((x) => x.sides?.length === 1);
  return v ? v.sides[0] : 'w';
}

export function playView(root, params = {}) {
  const s = (store.data.play ||= { openingId: null, varId: 'any', computer: null, strength: 'club' });
  const openings = getOpenings().filter((o) => o.variations.length);
  if (params.openingId) s.openingId = params.openingId;
  if (!openings.some((o) => o.id === s.openingId)) s.openingId = openings[0]?.id;
  let opening = openings.find((o) => o.id === s.openingId);
  if (params.openingId || !s.computer) s.computer = openingSide(opening);
  if (params.varId) s.varId = params.varId;

  // ---------- layout ----------
  const boardEl = h('div', { class: 'cg-board' });
  const evalBar = h('div', { class: 'evalbar' }, h('div', { class: 'evalbar-fill' }));
  const setupEl = h('div', { class: 'card play-setup' });
  const statusEl = h('div', { class: 'prompt' });
  const controls = h('div', { class: 'controls' });
  const movesEl = h('div', { class: 'movetree' });
  const feed = h('div', { class: 'feed' });
  root.append(h('div', { class: 'board-layout' },
    h('div', { class: 'board-col' }, h('div', { class: 'board-and-bar' }, evalBar, h('div', { class: 'board-wrap' }, boardEl))),
    h('div', { class: 'side-col' }, setupEl, statusEl, controls, movesEl, feed)));

  let board = null;
  let editing = false; // setup form open while a game is on
  let g = null;     // current game
  let token = 0;
  let timers = [];
  const later = (fn, ms) => timers.push(setTimeout(fn, ms));

  // ---------- setup ----------
  function renderSetup() {
    opening = openings.find((o) => o.id === s.openingId);
    const sel = (value, onChange, options) => h('select', { class: 'select', onChange: (e) => { onChange(e.target.value); store.save(); renderSetup(); } },
      options.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));
    const lines = opening.variations.filter((v) => v.sides.includes(s.computer));
    if (s.varId !== 'any' && !lines.some((v) => v.id === s.varId)) s.varId = 'any';
    if (g && !editing) {
      const line = s.varId === 'any' ? 'any line' : lines.find((v) => v.id === s.varId)?.name;
      fill(setupEl,
        h('div', { class: 'play-summary' },
          h('div', null, h('b', null, opening.name), h('div', { class: 'muted small' }, `Computer: ${sideName(s.computer)} · ${line} · ${strength().label}`)),
          h('div', { class: 'row' },
            h('button', { class: 'btn small', onClick: () => { editing = true; renderSetup(); } }, 'Change'),
            h('button', { class: 'btn small primary', onClick: newGame }, 'New game'))));
      return;
    }
    fill(setupEl,
      h('h3', null, 'Play an opening against the computer'),
      h('div', { class: 'play-form' },
        h('label', { class: 'field' }, h('span', null, 'Opening'),
          sel(s.openingId, (v) => { s.openingId = v; s.varId = 'any'; s.computer = openingSide(openings.find((o) => o.id === v)); }, openings.map((o) => [o.id, o.name]))),
        h('label', { class: 'field' }, h('span', null, 'The computer plays'),
          sel(s.computer, (v) => { s.computer = v; }, [['w', `White (you are Black)`], ['b', `Black (you are White)`]])),
        h('label', { class: 'field' }, h('span', null, 'Line'),
          sel(s.varId, (v) => { s.varId = v; }, [['any', `Any line (random each game)`], ...lines.map((v) => [v.id, v.name])])),
        h('label', { class: 'field' }, h('span', null, 'Strength after the opening'),
          sel(s.strength, (v) => { s.strength = v; }, STRENGTHS.map((x) => [x.id, x.label])))),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onClick: newGame }, g ? 'New game' : 'Start game')),
      openingSide(opening) !== s.computer && h('div', { class: 'muted small' },
        `${opening.name} is normally ${sideName(openingSide(opening))}'s opening, so the computer will play the other side of its lines.`));
  }

  // ---------- game ----------
  function newGame() {
    editing = false;
    token++;
    timers.forEach(clearTimeout); timers = [];
    engine.stop();
    opening = openings.find((o) => o.id === s.openingId);
    const pool = opening.variations.filter((v) => v.sides.includes(s.computer) && v.startFen === START_FEN);
    const chosen = s.varId === 'any' ? pool : pool.filter((v) => v.id === s.varId);
    // For "any", the computer commits to a random line but switches if you steer into another one.
    const target = chosen[Math.floor(Math.random() * chosen.length)];
    g = { chess: new Chess(), lines: chosen, target, inBook: true, left: null, over: false, history: [] };
    if (board) board.destroy();
    clear(boardEl);
    board = new Board(boardEl, { fen: START_FEN, orientation: s.computer === 'w' ? 'black' : 'white', movable: 'none', onMove });
    evalBar.classList.toggle('flip', s.computer === 'w');
    evalBar.style.visibility = 'hidden';
    clear(feed);
    feed.append(h('div', { class: 'feed-item intro' },
      h('b', null, opening.name), ' · ', s.varId === 'any' ? 'the computer picks a line' : target?.name,
      opening.blurb && h('p', { class: 'small' }, opening.blurb)));
    renderSetup();
    renderMoves();
    next();
  }

  const myColor = () => (s.computer === 'w' ? 'b' : 'w');

  function next() {
    if (g.over) return;
    if (gameOver()) return;
    if (g.chess.turn() === s.computer) computerMove();
    else yourTurn();
  }

  function yourTurn(extra) {
    board.setMovable(myColor() === 'w' ? 'white' : 'black');
    const book = bookFor(myColor());
    fill(statusEl,
      h('div', { class: 'prompt-main' }, h('b', null, 'Your move. '),
        g.inBook ? 'Still in the book.' : `Out of the book: Stockfish (${strength().label}) is playing.`),
      extra);
    statusEl.className = 'prompt you';
    renderControls(book);
  }

  // Book moves from the chosen lines for the current position, for the given side.
  function bookFor(color) {
    if (g.chess.turn() !== color) return [];
    const key = fenKey(g.chess.fen());
    const out = new Map();
    for (const v of g.lines) {
      const p = v.plies.find((x) => fenKey(x.fenBefore) === key);
      if (p) {
        if (!out.has(p.san)) out.set(p.san, { san: p.san, uci: p.uci, why: p.why, lines: [] });
        out.get(p.san).lines.push(v);
      }
    }
    return [...out.values()];
  }

  function computerMove() {
    const my = token;
    board.setMovable('none');
    renderControls([]);
    const book = bookFor(s.computer);
    if (book.length && g.inBook) {
      // Prefer the line we committed to; otherwise any line that reaches this position.
      const pick = book.find((b) => b.lines.includes(g.target)) || book[Math.floor(Math.random() * book.length)];
      if (!pick.lines.includes(g.target)) g.target = pick.lines[0];
      fill(statusEl, h('div', { class: 'prompt-main' }, `${sideName(s.computer)} is playing the book…`));
      statusEl.className = 'prompt opp';
      later(() => { if (my === token) play(pick.san, { book: true, why: pick.why, line: g.target }); }, 550);
      return;
    }
    if (g.inBook) leaveBook('computer');
    const st = strength();
    fill(statusEl, h('div', { class: 'prompt-main' }, `${sideName(s.computer)} is thinking…`));
    statusEl.className = 'prompt opp';
    engine.bestMove(g.chess.fen(), { movetime: st.movetime, skill: st.skill }).then((uci) => {
      if (my !== token || !uci || g.over) return;
      later(() => {
        const m = new Chess(g.chess.fen()).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        play(m.san, {});
      }, 150);
    });
  }

  function leaveBook(who, expected) {
    g.inBook = false;
    g.left = g.chess.history().length;
    feed.prepend(h('div', { class: 'feed-item sideline' },
      h('div', { class: 'feed-head' }, h('b', null, 'Out of the book'), h('span', { class: 'muted small' }, `after move ${Math.ceil(g.left / 2)}`)),
      h('div', { class: 'feed-why' }, who === 'you'
        ? (expected.length
          ? `You left the prepared lines. They play ${expected.map((b) => b.san).join(' or ')} here: ${expected[0].why || ''}`
          : 'You left the prepared lines.')
        : `The ${g.target ? `"${g.target.name}" line` : 'book'} ends here. Stockfish (${strength().label}) takes over.`)));
  }

  function onMove(move) {
    if (!g || g.over || g.chess.turn() !== myColor()) return false;
    const expected = bookFor(myColor());
    const inBookMove = expected.find((b) => b.san === move.san);
    g.history.push({ fen: g.chess.fen(), feed: feed.childElementCount, inBook: g.inBook, left: g.left, target: g.target });
    g.chess.move(move.san);
    later(() => {
      addFeed(move.san, myColor(), inBookMove?.why, inBookMove ? 'you' : (g.inBook ? 'you-miss' : 'you'));
      if (g.inBook && !inBookMove) leaveBook('you', expected);
      renderMoves();
      board.setShapes([]);
      next();
    }, 0);
    return true;
  }

  function play(san, { book, why }) {
    const before = g.chess.fen();
    g.chess.move(san);
    board.play(san);
    addFeed(san, s.computer, book ? why : null, 'opp', book, before);
    renderMoves();
    next();
  }

  function addFeed(san, color, why, kind, book) {
    const n = Math.ceil(g.chess.history().length / 2);
    feed.prepend(h('div', { class: `feed-item ${kind}` },
      h('div', { class: 'feed-head' },
        h('span', { class: 'feed-move' }, color === 'w' ? `${n}.${san}` : `${n}...${san}`),
        h('span', { class: 'muted small' }, kind === 'opp' ? (book ? `${sideName(color)} · book` : `${sideName(color)} · engine`) : 'You')),
      why && h('div', { class: 'feed-why' }, why)));
  }

  function renderMoves() {
    const hist = g.chess.history();
    fill(movesEl, hist.length ? hist.map((san, i) => h('span', { class: 'mv' + (i === hist.length - 1 ? ' current' : '') }, (i % 2 === 0 ? `${i / 2 + 1}.` : '') + san + ' ')) : h('span', { class: 'muted' }, 'No moves yet.'));
  }

  function gameOver() {
    const c = g.chess;
    if (!c.isGameOver()) return false;
    g.over = true;
    board.setMovable('none');
    let text;
    if (c.isCheckmate()) text = c.turn() === myColor() ? 'Checkmate. The computer wins this one.' : 'Checkmate! You win.';
    else if (c.isStalemate()) text = 'Stalemate: a draw.';
    else if (c.isThreefoldRepetition()) text = 'Draw by repetition.';
    else if (c.isInsufficientMaterial()) text = 'Draw: not enough material to mate.';
    else text = 'Draw.';
    finish(text);
    return true;
  }

  function finish(text) {
    fill(statusEl, h('div', { class: 'prompt-main' }, h('b', null, 'Game over. '), text),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary small', onClick: newGame }, 'Play again'),
        h('button', { class: 'btn small', onClick: analyse }, 'Analyse in Explore')));
    statusEl.className = 'prompt done';
    renderControls([]);
  }

  function takeBack() {
    // Undo your last move and the computer's reply.
    if (!g.history.length) return;
    token++;
    engine.stop();
    const prev = g.history.pop();
    const moves = g.chess.history();
    const c = new Chess();
    for (const san of moves) { if (c.fen() === prev.fen) break; c.move(san); }
    g.chess = c;
    g.over = false;
    Object.assign(g, { inBook: prev.inBook, left: prev.left, target: prev.target });
    board.setFen(c.fen(), undefined);
    board.setShapes([]);
    while (feed.childElementCount > prev.feed) feed.firstChild.remove();
    renderMoves();
    yourTurn();
  }

  function hint() {
    const book = bookFor(myColor());
    if (book.length && g.inBook) {
      board.setShapes(book.map((b) => arrow(b.uci.slice(0, 2), b.uci.slice(2, 4), 'blue')));
      yourTurn(h('div', { class: 'prompt-sub' }, `Book: ${book.map((b) => b.san).join(' or ')}. ${book[0].why || ''}`));
      return;
    }
    const my = token;
    engine.bestMove(g.chess.fen(), { movetime: 700, skill: 20 }).then((uci) => {
      if (my !== token || !uci) return;
      board.setShapes([arrow(uci.slice(0, 2), uci.slice(2, 4), 'yellow')]);
      yourTurn(h('div', { class: 'muted small' }, 'Hint: Stockfish\'s move is shown in yellow.'));
    });
  }

  function analyse() {
    go('explore', { moves: g.chess.history(), title: `${opening.name}: game vs computer` });
  }

  const strength = () => STRENGTHS.find((x) => x.id === s.strength) || STRENGTHS[2];

  function renderControls(book) {
    if (!g) { clear(controls); return; }
    fill(controls,
      !g.over && h('button', { class: 'btn small', onClick: hint, title: 'Book move if there is one, otherwise the engine\'s' }, book?.length && g.inBook ? 'Show book move' : 'Hint'),
      !g.over && h('button', { class: 'btn small', disabled: !g.history.length, onClick: takeBack }, 'Take back'),
      !g.over && h('button', { class: 'btn small', onClick: () => { g.over = true; token++; engine.stop(); finish('You resigned.'); } }, 'Resign'),
      h('button', { class: 'btn small', onClick: analyse }, 'Analyse in Explore'),
      h('button', { class: 'btn small ghost', onClick: () => go('home') }, 'Exit'));
  }

  renderSetup();
  if (params.autostart) newGame();
  else {
    board = new Board(boardEl, { fen: START_FEN, orientation: s.computer === 'w' ? 'black' : 'white', movable: 'none' });
    fill(statusEl, h('div', { class: 'prompt-main' }, 'Choose an opening and press ', h('b', null, 'Start game'), '.'));
  }

  return () => { token++; timers.forEach(clearTimeout); engine.stop(); board?.destroy(); store.save(); };
}
