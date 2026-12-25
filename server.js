const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const COLS = 20, ROWS = 20;
const TICK_RATE = 120;
const rooms = new Map();

function createGameState() {
  return {
    snake1: [{x: 5, y: 10}, {x: 4, y: 10}, {x: 3, y: 10}],
    snake2: [{x: 14, y: 10}, {x: 15, y: 10}, {x: 16, y: 10}],
    dir1: {x: 1, y: 0},
    dir2: {x: -1, y: 0},
    food: null,
    score1: 0,
    score2: 0,
    gameOver: false,
    winner: null,
    tickInterval: null,
  };
}

function spawnFood(snake1, snake2) {
  const free = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (!snake1.some(s => s.x === x && s.y === y) && !snake2.some(s => s.x === x && s.y === y)) {
        free.push({x, y});
      }
    }
  }
  return free.length ? free[Math.floor(Math.random() * free.length)] : null;
}

function gameTick(roomId) {
  const room = rooms.get(roomId);
  if (!room || room.gameState.gameOver || room.players.length < 2) return;

  const state = room.gameState;

  const head1 = { x: state.snake1[0].x + state.dir1.x, y: state.snake1[0].y + state.dir1.y };
  const head2 = { x: state.snake2[0].x + state.dir2.x, y: state.snake2[0].y + state.dir2.y };

  const wall1 = head1.x < 0 || head1.y < 0 || head1.x >= COLS || head1.y >= ROWS;
  const wall2 = head2.x < 0 || head2.y < 0 || head2.x >= COLS || head2.y >= ROWS;

  const eat1 = state.food && head1.x === state.food.x && head1.y === state.food.y;
  const eat2 = state.food && head2.x === state.food.x && head2.y === state.food.y;

  const body1 = eat1 ? state.snake1 : state.snake1.slice(0, -1);
  const body2 = eat2 ? state.snake2 : state.snake2.slice(0, -1);

  const self1 = body1.some(s => s.x === head1.x && s.y === head1.y);
  const self2 = body2.some(s => s.x === head2.x && s.y === head2.y);

  const headToHead = head1.x === head2.x && head1.y === head2.y;
  const hit1 = body2.some(s => s.x === head1.x && s.y === head1.y) || headToHead;
  const hit2 = body1.some(s => s.x === head2.x && s.y === head2.y) || headToHead;

  const dead1 = wall1 || self1 || hit1;
  const dead2 = wall2 || self2 || hit2;

  if (dead1 || dead2) {
    state.gameOver = true;
    if (dead1 && dead2) state.winner = 'draw';
    else if (dead1) state.winner = 2;
    else state.winner = 1;
    broadcastState(roomId);
    return;
  }

  if (eat1) {
    state.score1++;
    state.snake1.unshift(head1);
    state.food = spawnFood(state.snake1, state.snake2);
  } else {
    state.snake1.unshift(head1);
    state.snake1.pop();
  }

  if (eat2) {
    state.score2++;
    state.snake2.unshift(head2);
    state.food = spawnFood(state.snake1, state.snake2);
  } else {
    state.snake2.unshift(head2);
    state.snake2.pop();
  }

  broadcastState(roomId);
}

function broadcastState(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const payload = JSON.stringify({ type: 'state', ...room.gameState });
  room.players.forEach(p => {
    if (p.readyState === WebSocket.OPEN) p.send(payload);
  });
}

function startGame(roomId) {
  const room = rooms.get(roomId);
  if (room && !room.gameState.tickInterval) {
    room.gameState.tickInterval = setInterval(() => gameTick(roomId), TICK_RATE);
  }
}

wss.on('connection', (ws) => {
  ws.on('message', (msg) => {
    let data;
    try { data = JSON.parse(msg); } catch { return; }

    if (data.type === 'create') {
      const roomId = Math.random().toString(36).substring(2, 6).toUpperCase();
      const state = createGameState();
      state.food = spawnFood(state.snake1, state.snake2);
      const room = { players: [ws], gameState: state };
      rooms.set(roomId, room);
      ws.send(JSON.stringify({ type: 'created', roomId }));
    } else if (data.type === 'join') {
      const roomId = data.roomId;
      const room = rooms.get(roomId);
      if (room && room.players.length === 1) {
        room.players.push(ws);
        ws.send(JSON.stringify({ type: 'joined', roomId }));
        broadcastState(roomId);
        startGame(roomId);
      } else {
        ws.send(JSON.stringify({ type: 'error', message: 'Комната не найдена или уже заполнена' }));
      }
    } else if (data.type === 'input') {
      for (const [, r] of rooms.entries()) {
        const idx = r.players.indexOf(ws);
        if (idx !== -1) {
          if (r.gameState.gameOver) break;
          const dir = data.dir;
          if (!dir || (dir.x === 0 && dir.y === 0)) break;

          if (idx === 0) {
            const cur = r.gameState.dir1;
            if (!(cur.x === -dir.x && cur.y === -dir.y)) r.gameState.dir1 = dir;
          } else if (idx === 1) {
            const cur = r.gameState.dir2;
            if (!(cur.x === -dir.x && cur.y === -dir.y)) r.gameState.dir2 = dir;
          }
          break;
        }
      }
    }
  });

  ws.on('close', () => {
    for (const [id, room] of rooms.entries()) {
      room.players = room.players.filter(p => p !== ws);
      if (room.players.length === 0) {
        if (room.gameState.tickInterval) clearInterval(room.gameState.tickInterval);
        rooms.delete(id);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
