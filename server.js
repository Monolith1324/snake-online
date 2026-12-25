const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const CELL = 20;
const COLS = 40;
const ROWS = 40;
const WIN_SCORE = 150;

const rooms = new Map();

function makeSnake(x, y, dx) {
  return {
    body: [{ x, y }, { x: x - dx, y }, { x: x - 2 * dx, y }],
    dir: { x: dx, y: 0 },
    nextDir: { x: dx, y: 0 },
    score: 0,
    alive: true,
  };
}

function spawnFood(state) {
  const occupied = new Set();
  state.p1.body.forEach(s => occupied.add(s.x + ',' + s.y));
  state.p2.body.forEach(s => occupied.add(s.x + ',' + s.y));
  const free = [];
  for (let x = 0; x < COLS; x++) {
    for (let y = 0; y < ROWS; y++) {
      if (!occupied.has(x + ',' + y)) free.push({ x, y });
    }
  }
  state.food = free.length ? free[Math.floor(Math.random() * free.length)] : null;
}

function createRoomState(settings) {
  const state = {
    walls: settings.walls !== false,
    speed: [160, 120, 90, 65].includes(Number(settings.speed)) ? Number(settings.speed) : 120,
    p1: makeSnake(10, 20, 1),
    p2: makeSnake(30, 20, -1),
    food: null,
    gameOver: false,
    paused: false,
    winner: null,
    winReason: null,
    tickCount: 0,
  };
  spawnFood(state);
  return state;
}

function generateRoomId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id = '';
  do {
    id = '';
    for (let i = 0; i < 4; i++) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
  } while (rooms.has(id));
  return id;
}

function nextHead(snake) {
  return {
    x: snake.body[0].x + snake.nextDir.x,
    y: snake.body[0].y + snake.nextDir.y,
  };
}

function tickRoom(room) {
  const state = room.state;
  if (state.gameOver || state.paused) return;

  state.tickCount++;

  const newHeads = {
    p1: nextHead(state.p1),
    p2: nextHead(state.p2),
  };

  // Стены / телепорт
  for (const key of ['p1', 'p2']) {
    const head = newHeads[key];
    if (state.walls) {
      if (head.x < 0 || head.x >= COLS || head.y < 0 || head.y >= ROWS) {
        state[key].alive = false;
      }
    } else {
      head.x = (head.x + COLS) % COLS;
      head.y = (head.y + ROWS) % ROWS;
    }
  }

  // Столкновение с собой
  for (const key of ['p1', 'p2']) {
    const head = newHeads[key];
    const snake = state[key];
    if (!snake.alive) continue;
    const willEat = state.food && head.x === state.food.x && head.y === state.food.y;
    const bodyCheck = willEat ? snake.body : snake.body.slice(0, -1);
    if (bodyCheck.some(s => s.x === head.x && s.y === head.y)) {
      snake.alive = false;
    }
  }

  // Столкновение змеек
  const h1 = newHeads.p1;
  const h2 = newHeads.p2;
  if (state.p1.alive && state.p2.alive && h1.x === h2.x && h1.y === h2.y) {
    state.p1.alive = false;
    state.p2.alive = false;
  } else {
    if (state.p1.alive && state.p2.alive && state.p2.body.some(s => s.x === h1.x && s.y === h1.y)) {
      state.p1.alive = false;
    }
    if (state.p2.alive && state.p1.alive && state.p1.body.some(s => s.x === h2.x && s.y === h2.y)) {
      state.p2.alive = false;
    }
  }

  // Движение и поедание еды
  const eatenBy = { p1: false, p2: false };
  for (const key of ['p1', 'p2']) {
    const snake = state[key];
    const head = newHeads[key];
    if (!snake.alive) continue;

    snake.dir = snake.nextDir;
    snake.body.unshift(head);

    const ate = state.food && head.x === state.food.x && head.y === state.food.y;
    if (ate) {
      snake.score++;
      eatenBy[key] = true;
    } else {
      snake.body.pop();
    }
  }

  if (eatenBy.p1 || eatenBy.p2) {
    spawnFood(state);
  }

  // Проверка конца игры
  if (state.p1.score >= WIN_SCORE && state.p2.score >= WIN_SCORE) {
    state.winner = 'draw';
    state.winReason = 'score';
    state.gameOver = true;
  } else if (state.p1.score >= WIN_SCORE) {
    state.winner = 'p1';
    state.winReason = 'score';
    state.gameOver = true;
  } else if (state.p2.score >= WIN_SCORE) {
    state.winner = 'p2';
    state.winReason = 'score';
    state.gameOver = true;
  } else if (!state.p1.alive || !state.p2.alive) {
    if (!state.p1.alive && !state.p2.alive) {
      state.winner = 'draw';
      state.winReason = 'death';
    } else if (!state.p1.alive) {
      state.winner = 'p2';
      state.winReason = 'death';
    } else {
      state.winner = 'p1';
      state.winReason = 'death';
    }
    state.gameOver = true;
  }

  broadcastRoom(room);
}

function broadcastRoom(room) {
  const payload = JSON.stringify({
    type: 'state',
    ...room.state,
    names: room.names,
    speed: room.settings.speed,
    walls: room.settings.walls,
  });
  room.players.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  });
}

function stopRoomLoop(room) {
  if (room.interval) {
    clearInterval(room.interval);
    room.interval = null;
  }
}

function startRoomLoop(room) {
  stopRoomLoop(room);
  room.interval = setInterval(() => tickRoom(room), room.settings.speed);
}

function sendJson(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

wss.on('connection', (ws) => {
  ws.on('message', (msg) => {
    let data;
    try {
      data = JSON.parse(msg);
    } catch {
      return;
    }

    if (data.type === 'create') {
      const roomId = generateRoomId();
      const settings = {
        speed: Number(data.speed) || 120,
        walls: data.walls !== false,
      };
      const room = {
        id: roomId,
        players: [ws],
        names: [String(data.name || 'Игрок 1').slice(0, 16), 'Игрок 2'],
        settings,
        state: createRoomState(settings),
        interval: null,
      };
      rooms.set(roomId, room);
      ws._roomId = roomId;
      ws._playerIndex = 0;
      sendJson(ws, { type: 'created', roomId });
    } else if (data.type === 'join') {
      const roomId = String(data.roomId || '').trim().toUpperCase();
      const room = rooms.get(roomId);
      if (!room) {
        sendJson(ws, { type: 'error', message: 'Комната не найдена' });
        return;
      }
      if (room.players.length >= 2) {
        sendJson(ws, { type: 'error', message: 'Комната уже заполнена' });
        return;
      }
      room.players.push(ws);
      room.names[1] = String(data.name || 'Игрок 2').slice(0, 16);
      ws._roomId = roomId;
      ws._playerIndex = 1;

      sendJson(ws, { type: 'joined', roomId, playerIndex: 1 });
      sendJson(room.players[0], { type: 'opponentJoined', roomId });

      broadcastRoom(room);
      startRoomLoop(room);
    } else if (data.type === 'input') {
      const room = rooms.get(ws._roomId);
      if (!room || room.state.gameOver || room.state.paused) return;
      const key = ws._playerIndex === 0 ? 'p1' : 'p2';
      const snake = room.state[key];
      if (!snake || !snake.alive || !data.dir) return;
      const d = data.dir;
      if (Math.abs(d.x) + Math.abs(d.y) !== 1) return;
      // запрет разворота на 180
      if (snake.dir.x === -d.x && snake.dir.y === -d.y) return;
      snake.nextDir = { x: d.x, y: d.y };
    } else if (data.type === 'pause') {
      const room = rooms.get(ws._roomId);
      if (!room || room.state.gameOver) return;
      room.state.paused = !room.state.paused;
      broadcastRoom(room);
    } else if (data.type === 'restart') {
      const room = rooms.get(ws._roomId);
      if (!room) return;
      room.state = createRoomState(room.settings);
      broadcastRoom(room);
      startRoomLoop(room);
    }
  });

  ws.on('close', () => {
    const roomId = ws._roomId;
    if (!roomId) return;
    const room = rooms.get(roomId);
    if (!room) return;

    room.players = room.players.filter(p => p !== ws);
    if (room.players.length === 0) {
      stopRoomLoop(room);
      rooms.delete(roomId);
    } else {
      stopRoomLoop(room);
      room.state.gameOver = true;
      sendJson(room.players[0], { type: 'opponentLeft' });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
