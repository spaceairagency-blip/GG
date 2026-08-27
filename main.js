import * as THREE from 'three';
import { World } from './world.js';
import { Player } from './player.js';
import { SurvivalSystem, BUILD_RECIPES } from './survival.js';

/**
 * main.js
 * -------
 * Bootstraps the renderer, scene, camera, and ties together World,
 * Player, and SurvivalSystem into the game loop. Handles UI screens
 * (loading, menu, death, HUD), gathering, the inventory modal, the
 * build menu + placement flow, eat/drink prompts, and sleep.
 */

// ---------- DOM refs ----------
const loadingScreen = document.getElementById('loading-screen');
const progressFill = document.getElementById('progress-fill');
const loadingText = document.getElementById('loading-text');
const menuOverlay = document.getElementById('menu-overlay');
const deathOverlay = document.getElementById('death-overlay');
const hud = document.getElementById('hud');
const startBtn = document.getElementById('start-btn');
const restartBtn = document.getElementById('restart-btn');
const survivedTimeEl = document.getElementById('survived-time');
const interactPrompt = document.getElementById('interact-prompt');

const inventoryModal = document.getElementById('inventory-modal');
const inventoryGrid = document.getElementById('inventory-grid');
const inventoryToggleBtn = document.getElementById('inventory-toggle-btn');

const buildModal = document.getElementById('build-modal');
const buildGrid = document.getElementById('build-grid');
const buildToggleBtn = document.getElementById('build-toggle-btn');

const eatPromptBtn = document.getElementById('eat-prompt');
const drinkPromptBtn = document.getElementById('drink-prompt');
const sleepBtn = document.getElementById('sleep-btn');

// ---------- Renderer / Scene / Camera ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 500);

// ---------- Simulate loading progress while world initializes ----------
let fakeProgress = 0;
const loadingInterval = setInterval(() => {
  fakeProgress += Math.random() * 12;
  if (fakeProgress > 92) fakeProgress = 92;
  progressFill.style.width = `${fakeProgress}%`;
}, 120);

// ---------- Build world & player ----------
const world = new World(scene);
const player = new Player(camera, renderer.domElement, world);
scene.add(player.getObject());

let dayNumber = 1;
let lastIsDaytime = world.isDaytime();

const survival = new SurvivalSystem(onPlayerDeath);

// Which build recipe is currently selected for placement (null = not building)
let activeBuildType = null;

// finish "loading" shortly after setup (gives GLTF loader a moment to try the field model)
setTimeout(() => {
  clearInterval(loadingInterval);
  progressFill.style.width = '100%';
  loadingText.textContent = 'Ready!';
  setTimeout(() => {
    loadingScreen.classList.add('hidden');
    menuOverlay.classList.remove('hidden');
  }, 350);
}, 900);

// ---------- Pointer lock / menu flow ----------
startBtn.addEventListener('click', () => {
  player.lock();
});

restartBtn.addEventListener('click', () => {
  restartGame();
  player.lock();
});

player.controls.addEventListener('lock', () => {
  menuOverlay.classList.add('hidden');
  deathOverlay.classList.add('hidden');
  hud.classList.remove('hidden');
});

player.controls.addEventListener('unlock', () => {
  if (!survival.isDead && inventoryModal.classList.contains('hidden') && buildModal.classList.contains('hidden')) {
    hud.classList.add('hidden');
    menuOverlay.classList.remove('hidden');
  }
});

function onPlayerDeath() {
  hud.classList.add('hidden');
  survivedTimeEl.textContent = `You survived ${survival.formatTime()}`;
  deathOverlay.classList.remove('hidden');
  player.unlock();
}

function restartGame() {
  survival.reset();
  const obj = player.getObject();
  obj.position.set(0, player.height, 5);
  player.velocity.set(0, 0, 0);
  deathOverlay.classList.add('hidden');
  activeBuildType = null;
}

// ---------- Gathering interaction ----------
function tryGather() {
  if (!player.isLocked() || survival.isDead) return;
  const target = player.getTargetedResource();
  if (!target) return;

  if (target.infinite) {
    // water source — always gatherable
    survival.addItem('water', 1);
    survival.showToast('+1 Water');
    return;
  }

  if (target.gathered) return;

  survival.addItem(target.type, target.amount);
  survival.showToast(`+${target.amount} ${capitalize(target.type)}`);

  target.gathered = true;
  target.timer = 0;
  target.mesh.visible = false;
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

document.addEventListener('click', (e) => {
  if (!player.isLocked()) return;

  // If in build-placement mode, place the structure instead of gathering
  if (activeBuildType) {
    tryPlaceBuilding();
    return;
  }

  tryGather();
});

document.addEventListener('keydown', (e) => {
  if (e.code === 'KeyE') tryGather();
  if (e.code === 'KeyI') toggleModal(inventoryModal, true);
  if (e.code === 'KeyB') toggleModal(buildModal, true);
  if (e.code === 'Escape') {
    cancelBuildMode();
    toggleModal(inventoryModal, false);
    toggleModal(buildModal, false);
  }
});

// ---------- Interact prompt (crosshair feedback) ----------
function updateInteractPrompt() {
  if (!player.isLocked() || activeBuildType) {
    interactPrompt.classList.add('hidden');
    return;
  }
  const target = player.getTargetedResource();
  if (target && (!target.gathered || target.infinite)) {
    interactPrompt.classList.remove('hidden');
  } else {
    interactPrompt.classList.add('hidden');
  }
}

// ---------- Inventory modal ----------
const INVENTORY_DISPLAY = [
  { key: 'wood', icon: '🪵', name: 'Wood', edible: false },
  { key: 'stone', icon: '🪨', name: 'Stone', edible: false },
  { key: 'berry', icon: '🍓', name: 'Berries', edible: true, action: 'eat' },
  { key: 'water', icon: '💧', name: 'Water', edible: true, action: 'drink' },
  { key: 'cookedMeat', icon: '🍖', name: 'Cooked Meat', edible: true, action: 'eat' },
];

function renderInventoryModal() {
  inventoryGrid.innerHTML = '';
  for (const item of INVENTORY_DISPLAY) {
    const count = survival.inventory[item.key] || 0;
    const div = document.createElement('div');
    div.className = 'modal-item' + (item.edible && count > 0 ? '' : item.edible ? ' disabled' : '');
    div.innerHTML = `
      <span class="item-icon">${item.icon}</span>
      <span class="item-name">${item.name}</span>
      <span class="item-count">x${count}</span>
    `;
    if (item.edible) {
      div.addEventListener('click', () => {
        if (count <= 0) return;
        if (item.action === 'eat') survival.eatFood();
        if (item.action === 'drink') survival.drinkWater();
        renderInventoryModal();
      });
    }
    inventoryGrid.appendChild(div);
  }
}

function toggleModal(modal, forceOpen) {
  const isOpen = !modal.classList.contains('hidden');
  const shouldOpen = forceOpen === undefined ? !isOpen : forceOpen;

  if (shouldOpen && !player.isLocked() && !survival.isDead) return; // don't open from menu

  if (shouldOpen) {
    if (modal === inventoryModal) renderInventoryModal();
    if (modal === buildModal) renderBuildModal();
    modal.classList.remove('hidden');
    player.unlock();
  } else {
    modal.classList.add('hidden');
  }
}

inventoryToggleBtn.addEventListener('mousedown', (e) => {
  e.stopPropagation();
  if (player.isLocked()) player.unlock();
});
inventoryToggleBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleModal(inventoryModal, true);
});
document.querySelectorAll('.modal-close').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-close');
    document.getElementById(targetId).classList.add('hidden');
    player.lock();
  });
});

// ---------- Build menu ----------
function renderBuildModal() {
  buildGrid.innerHTML = '';
  for (const [type, recipe] of Object.entries(BUILD_RECIPES)) {
    const canAfford = survival.hasEnough(recipe.cost);
    const costText = Object.entries(recipe.cost).map(([k, v]) => `${v} ${k}`).join(', ');

    const div = document.createElement('div');
    div.className = 'modal-item' + (canAfford ? '' : ' disabled');
    const icon = type === 'house' ? '🏠' : type === 'campfire' ? '🔥' : '🧱';
    div.innerHTML = `
      <span class="item-icon">${icon}</span>
      <span class="item-name">${recipe.label}</span>
      <span class="item-cost">${costText}</span>
    `;
    div.addEventListener('click', () => {
      if (!canAfford) return;
      activeBuildType = type;
      buildModal.classList.add('hidden');
      player.lock();
      survival.showToast(`Selected ${recipe.label} — click in the world to place it.`);
    });
    buildGrid.appendChild(div);
  }
}

function cancelBuildMode() {
  activeBuildType = null;
}

function tryPlaceBuilding() {
  if (!activeBuildType) return;
  const recipe = BUILD_RECIPES[activeBuildType];
  if (!recipe || !survival.hasEnough(recipe.cost)) {
    survival.showToast('Not enough materials.');
    activeBuildType = null;
    return;
  }

  const { position, yaw } = player.getBuildPlacement(5);
  const spent = survival.build(activeBuildType, position);
  if (spent) {
    world.placeBuilding(activeBuildType, position, yaw);
  }
  activeBuildType = null;
}

// NOTE: while pointer lock is active there is no free OS cursor, so plain
// 'click' events on on-screen HUD buttons never land. We unlock pointer lock
// on 'mousedown' (which still fires while locked) before the click completes,
// so the button becomes clickable. Keyboard shortcuts are provided as a
// reliable backup for every action below.
function unlockBeforeClick(el, handler) {
  el.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    if (player.isLocked()) player.unlock();
  });
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    handler();
  });
}

unlockBeforeClick(buildToggleBtn, () => toggleModal(buildModal, true));

// ---------- Eat / Drink prompts ----------
unlockBeforeClick(eatPromptBtn, () => { survival.eatFood(); player.lock(); });
unlockBeforeClick(drinkPromptBtn, () => { survival.drinkWater(); player.lock(); });

// ---------- Sleep ----------
function trySleep() {
  const isDaytime = world.isDaytime();
  if (!survival.canSleep(isDaytime)) return;

  survival.isSleeping = true;
  hud.classList.add('sleeping');

  // Fade to a brief "sleeping" pause, then jump to morning (time fraction 0.28 = just past sunrise)
  setTimeout(() => {
    world.setTime(0.28);
    dayNumber++;
    lastIsDaytime = true;
    survival.isSleeping = false;
    survival.applySleepRecovery();
    hud.classList.remove('sleeping');
  }, 900);
}

unlockBeforeClick(sleepBtn, () => { trySleep(); player.lock(); });

// Keyboard fallbacks: F to sleep (when available), B already opens build menu
document.addEventListener('keydown', (e) => {
  if (e.code === 'KeyF') trySleep();
});

// ---------- Resize handling ----------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- Main loop ----------
const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const delta = Math.min(clock.getDelta(), 0.1);

  if (!survival.isSleeping) {
    world.update(delta);
  }

  const isDaytime = world.isDaytime();
  if (isDaytime && !lastIsDaytime) dayNumber++;
  lastIsDaytime = isDaytime;

  if (player.isLocked() && !survival.isDead && !survival.isSleeping) {
    const sprinting = player.update(delta, survival.canSprint());
    survival.update(delta, sprinting, isDaytime, dayNumber);
    updateInteractPrompt();
  }

  survival.updateTimeUI(world.time, world.getClockLabel(), isDaytime);

  renderer.render(scene, camera);
}

animate();
