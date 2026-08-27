import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * World module
 * -------------
 * Builds the scene, lighting, sky, ground, and gatherable resources.
 *
 * FIELD MODEL:
 * Uses the Sketchfab model "layout (dragon place)" by 3DWorkbench
 * (CC-BY-4.0 — https://sketchfab.com/3d-models/layout-dragon-place-b80360833e544a2db60975e7a2c593c9)
 * as the game's environment/field. The model is loaded from:
 *
 *      assets/field/scene.gltf
 *
 * Since it's a raw Sketchfab export, its scale/origin don't line up with
 * the game world by default — on load we compute its bounding box, scale
 * it to a sensible footprint, and re-center it at the origin so it sits
 * on the ground plane. Player ground collision then raycasts against the
 * model's own terrain-like meshes (Ground / Road / Dragon_platform)
 * instead of the flat procedural plane, which remains only as a fallback
 * if the model fails to load.
 */

export const FIELD_MODEL_PATH = 'assets/field/scene.gltf';
export const CHICKEN_MODEL_PATH = 'assets/chicken/scene.gltf';
const FIELD_TARGET_SPAN = 360; // desired width/depth (units) after normalizing scale
const FIELD_TERRAIN_NODE_NAMES = ['Ground', 'Road', 'Dragon_platform'];
const CHICKEN_TARGET_SIZE = 0.9; // desired height (units) after normalizing scale

export class World {
  constructor(scene) {
    this.scene = scene;
    this.resources = [];       // gatherable objects {mesh, type, amount}
    this.collidables = [];     // objects the player collides with
    this.usingCustomField = false;
    this.terrainMeshes = [];   // custom field's walkable surfaces, once loaded
    this.buildings = [];       // placed house-system structures

    this.chickens = [];        // huntable chicken NPCs
    this._chickenTemplate = null; // cached loaded chicken mesh, cloned per spawn

    this.clock = new THREE.Clock();
    this.dayLength = 240; // seconds per full day/night cycle
    this.time = 0.25;     // 0 = midnight, 0.25 = sunrise, 0.5 = noon

    this._setupLighting();
    this._setupSky();
    this._setupGround();
    this._loadFieldModel();
    this._scatterResources();
    this._scatterWater();
    this._loadChickenModel();
  }

  _setupLighting() {
    this.ambient = new THREE.HemisphereLight(0xaee4ff, 0x3a2f1c, 0.7);
    this.scene.add(this.ambient);

    this.sun = new THREE.DirectionalLight(0xfff2d1, 1.4);
    this.sun.position.set(50, 80, 30);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = -100;
    this.sun.shadow.camera.right = 100;
    this.sun.shadow.camera.top = 100;
    this.sun.shadow.camera.bottom = -100;
    this.sun.shadow.camera.far = 300;
    this.sun.shadow.bias = -0.0005;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
  }

  _setupSky() {
    this.scene.background = new THREE.Color(0x8ecbff);
    this.scene.fog = new THREE.FogExp2(0xbfe3ff, 0.012);
  }

  _setupGround() {
    // Fallback procedural ground (used if custom model doesn't load,
    // or kept beneath it as a collision plane either way)
    const groundGeo = new THREE.PlaneGeometry(400, 400, 64, 64);
    groundGeo.rotateX(-Math.PI / 2);

    // gentle random height variation for visual interest
    const pos = groundGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = Math.sin(x * 0.05) * Math.cos(z * 0.05) * 1.2
               + Math.sin(x * 0.15 + z * 0.1) * 0.4;
      pos.setY(i, h);
    }
    groundGeo.computeVertexNormals();

    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x5d8a3a,
      roughness: 1,
      metalness: 0,
    });

    this.ground = new THREE.Mesh(groundGeo, groundMat);
    this.ground.receiveShadow = true;
    this.ground.name = 'ground';
    this.scene.add(this.ground);

    // simple raycast-based height sampler for the procedural ground
    this._groundRaycaster = new THREE.Raycaster();
  }

  _loadFieldModel() {
    const loader = new GLTFLoader();
    loader.load(
      FIELD_MODEL_PATH,
      (gltf) => {
        const model = gltf.scene;
        model.traverse((child) => {
          if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            if (child.material) {
              child.material.side = THREE.FrontSide;
            }
          }
        });

        // --- Normalize scale & position ---
        // Raw Sketchfab exports rarely line up with an arbitrary game world,
        // so measure the model, scale it to a sensible footprint, and
        // recenter it so its lowest point sits on y = 0 at the origin.
        let box = new THREE.Box3().setFromObject(model);
        const rawSize = new THREE.Vector3();
        box.getSize(rawSize);
        const largestSpan = Math.max(rawSize.x, rawSize.z) || 1;
        const scale = FIELD_TARGET_SPAN / largestSpan;
        model.scale.setScalar(scale);

        box = new THREE.Box3().setFromObject(model);
        const center = new THREE.Vector3();
        box.getCenter(center);
        model.position.x -= center.x;
        model.position.z -= center.z;
        model.position.y -= box.min.y;

        // --- Identify walkable terrain meshes for collision ---
        this.terrainMeshes = [];
        model.traverse((child) => {
          if (FIELD_TERRAIN_NODE_NAMES.includes(child.name)) {
            this.terrainMeshes.push(child);
          }
        });

        // Hide the procedural placeholder ground now that we have real terrain,
        // but keep it in the scene (invisible) as a raycast fallback.
        this.ground.material.transparent = true;
        this.ground.material.opacity = 0;
        this.ground.material.depthWrite = false;

        this.scene.add(model);
        this.fieldModel = model;
        this.usingCustomField = true;

        // Resources were scattered against the placeholder plane before
        // the model finished loading — snap them onto the real terrain now.
        this._snapResourcesToGround();

        console.log('[World] Custom field model loaded from', FIELD_MODEL_PATH, '— scale factor:', scale.toFixed(4));
      },
      undefined,
      (err) => {
        console.log('[World] Field model failed to load from', FIELD_MODEL_PATH, '— using procedural field.', err);
      }
    );
  }

  _snapResourcesToGround() {
    for (const res of this.resources) {
      const y = this.getGroundHeight(res.mesh.position.x, res.mesh.position.z);
      res.mesh.position.y = res.infinite ? y + 0.05 : y;
    }
  }

  getGroundHeight(x, z) {
    const origin = new THREE.Vector3(x, 1000, z);
    const down = new THREE.Vector3(0, -1, 0);

    if (this.terrainMeshes.length > 0) {
      this._groundRaycaster.set(origin, down);
      const hits = this._groundRaycaster.intersectObjects(this.terrainMeshes, true);
      if (hits.length > 0) return hits[0].point.y;
    }

    // Fallback: procedural placeholder plane (used before the model loads,
    // or if it fails to load at all)
    this._groundRaycaster.set(new THREE.Vector3(x, 200, z), down);
    const hits = this._groundRaycaster.intersectObject(this.ground, false);
    if (hits.length > 0) return hits[0].point.y;
    return 0;
  }

  _scatterResources() {
    // Trees (wood source)
    for (let i = 0; i < 40; i++) {
      const x = (Math.random() - 0.5) * 300;
      const z = (Math.random() - 0.5) * 300;
      if (Math.abs(x) < 8 && Math.abs(z) < 8) continue; // keep spawn clear
      const y = this.getGroundHeight(x, z);
      const tree = this._createTree();
      tree.position.set(x, y, z);
      tree.rotation.y = Math.random() * Math.PI * 2;
      this.scene.add(tree);
      this.resources.push({ mesh: tree, type: 'wood', amount: 5, respawnTime: 30, gathered: false, timer: 0 });
      this.collidables.push(tree);
    }

    // Rocks (stone source)
    for (let i = 0; i < 30; i++) {
      const x = (Math.random() - 0.5) * 300;
      const z = (Math.random() - 0.5) * 300;
      if (Math.abs(x) < 8 && Math.abs(z) < 8) continue;
      const y = this.getGroundHeight(x, z);
      const rock = this._createRock();
      rock.position.set(x, y, z);
      rock.rotation.y = Math.random() * Math.PI * 2;
      this.scene.add(rock);
      this.resources.push({ mesh: rock, type: 'stone', amount: 3, respawnTime: 25, gathered: false, timer: 0 });
      this.collidables.push(rock);
    }

    // Berry bushes (food source)
    for (let i = 0; i < 25; i++) {
      const x = (Math.random() - 0.5) * 280;
      const z = (Math.random() - 0.5) * 280;
      if (Math.abs(x) < 8 && Math.abs(z) < 8) continue;
      const y = this.getGroundHeight(x, z);
      const bush = this._createBush();
      bush.position.set(x, y, z);
      this.scene.add(bush);
      this.resources.push({ mesh: bush, type: 'berry', amount: 3, respawnTime: 20, gathered: false, timer: 0 });
    }
  }

  _scatterWater() {
    // A couple of ponds
    for (let i = 0; i < 3; i++) {
      const x = (Math.random() - 0.5) * 200;
      const z = (Math.random() - 0.5) * 200;
      const y = this.getGroundHeight(x, z) + 0.05;
      const geo = new THREE.CircleGeometry(6 + Math.random() * 4, 24);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshStandardMaterial({
        color: 0x2a72c9,
        roughness: 0.1,
        metalness: 0.3,
        transparent: true,
        opacity: 0.85,
      });
      const pond = new THREE.Mesh(geo, mat);
      pond.position.set(x, y, z);
      pond.name = 'water';
      this.scene.add(pond);
      this.resources.push({ mesh: pond, type: 'water', amount: 999, respawnTime: 0, gathered: false, timer: 0, infinite: true });
    }
  }

  _createTree() {
    const group = new THREE.Group();
    const trunkGeo = new THREE.CylinderGeometry(0.3, 0.4, 3, 8);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4226, roughness: 1 });
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.position.y = 1.5;
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    group.add(trunk);

    const leafGeo = new THREE.ConeGeometry(1.8, 3.5, 8);
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x2f6b34, roughness: 1 });
    const leaves = new THREE.Mesh(leafGeo, leafMat);
    leaves.position.y = 4;
    leaves.castShadow = true;
    leaves.receiveShadow = true;
    group.add(leaves);

    group.userData.type = 'wood';
    return group;
  }

  _createRock() {
    const geo = new THREE.DodecahedronGeometry(0.6 + Math.random() * 0.4, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8a8a8a, roughness: 1, flatShading: true });
    const rock = new THREE.Mesh(geo, mat);
    rock.position.y = 0.3;
    rock.castShadow = true;
    rock.receiveShadow = true;
    rock.userData.type = 'stone';
    return rock;
  }

  _createBush() {
    const group = new THREE.Group();
    const bushGeo = new THREE.SphereGeometry(0.7, 8, 8);
    const bushMat = new THREE.MeshStandardMaterial({ color: 0x2f7d3a, roughness: 1 });
    const bush = new THREE.Mesh(bushGeo, bushMat);
    bush.position.y = 0.6;
    bush.castShadow = true;
    bush.receiveShadow = true;
    group.add(bush);

    for (let i = 0; i < 5; i++) {
      const berryGeo = new THREE.SphereGeometry(0.08, 6, 6);
      const berryMat = new THREE.MeshStandardMaterial({ color: 0xc41e3a, roughness: 0.5 });
      const berry = new THREE.Mesh(berryGeo, berryMat);
      const angle = Math.random() * Math.PI * 2;
      const r = 0.6;
      berry.position.set(Math.cos(angle) * r, 0.6 + Math.random() * 0.4, Math.sin(angle) * r);
      group.add(berry);
    }
    group.userData.type = 'berry';
    return group;
  }

  update(delta, playerPos) {
    // Day/night cycle
    this.time += delta / this.dayLength;
    if (this.time > 1) this.time -= 1;

    this._applyTimeOfDay();

    // Resource respawn timers
    for (const res of this.resources) {
      if (res.gathered && !res.infinite) {
        res.timer += delta;
        if (res.timer >= res.respawnTime) {
          res.gathered = false;
          res.timer = 0;
          res.mesh.visible = true;
        }
      }
    }

    if (playerPos) this._updateChickens(delta, playerPos);
  }

  _applyTimeOfDay() {
    const angle = this.time * Math.PI * 2 - Math.PI / 2;
    const radius = 100;
    this.sun.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius, 30);
    this.sun.target.position.set(0, 0, 0);

    const dayFactor = Math.max(0, Math.sin(this.time * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5);
    this.sun.intensity = 0.15 + dayFactor * 1.3;
    this.ambient.intensity = 0.2 + dayFactor * 0.6;

    const skyDay = new THREE.Color(0x8ecbff);
    const skyNight = new THREE.Color(0x0a0e2a);
    const sky = skyNight.clone().lerp(skyDay, dayFactor);
    this.scene.background = sky;
    this.scene.fog.color = sky;
  }

  /** Jump straight to a given time fraction (0-1) — used by the sleep feature */
  setTime(fraction) {
    this.time = ((fraction % 1) + 1) % 1;
    this._applyTimeOfDay();
  }

  /** Returns "HH:MM" for the current in-game time */
  getClockLabel() {
    const totalMinutes = Math.floor(this.time * 24 * 60);
    const h = Math.floor(totalMinutes / 60) % 24;
    const m = totalMinutes % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  isDaytime() {
    return this.time > 0.22 && this.time < 0.78;
  }

  // ---------- Chickens (huntable NPCs) ----------

  _loadChickenModel() {
    const loader = new GLTFLoader();
    loader.load(
      CHICKEN_MODEL_PATH,
      (gltf) => {
        const template = gltf.scene;
        template.traverse((child) => {
          if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
          }
        });

        // Normalize scale so the chicken is a sensible small size
        const box = new THREE.Box3().setFromObject(template);
        const size = new THREE.Vector3();
        box.getSize(size);
        const largest = Math.max(size.x, size.y, size.z) || 1;
        const scale = CHICKEN_TARGET_SIZE / largest;
        template.scale.setScalar(scale);

        // Recompute box after scaling to know its own local vertical offset
        const box2 = new THREE.Box3().setFromObject(template);
        template.userData.footOffset = -box2.min.y; // lift so feet sit at y=0 when placed

        this._chickenTemplate = template;
        this._spawnChickens();
        console.log('[World] Chicken model loaded — scale factor:', scale.toFixed(4));
      },
      undefined,
      (err) => {
        console.log('[World] Chicken model failed to load — no huntable chickens this session.', err);
      }
    );
  }

  _spawnChickens(count = 14) {
    if (!this._chickenTemplate) return;
    for (let i = 0; i < count; i++) {
      const x = (Math.random() - 0.5) * 260;
      const z = (Math.random() - 0.5) * 260;
      const mesh = this._chickenTemplate.clone(true);
      const y = this.getGroundHeight(x, z) + this._chickenTemplate.userData.footOffset;
      mesh.position.set(x, y, z);
      mesh.rotation.y = Math.random() * Math.PI * 2;
      this.scene.add(mesh);

      this.chickens.push({
        mesh,
        alive: true,
        health: 2,               // hits required to down it
        wanderTarget: mesh.position.clone(),
        wanderTimer: Math.random() * 3,
        speed: 1.2 + Math.random() * 0.6,
        fleeing: false,
      });
    }
  }

  _updateChickens(delta, playerPos) {
    for (const c of this.chickens) {
      if (!c.alive) continue;

      const distToPlayer = c.mesh.position.distanceTo(playerPos);
      c.fleeing = distToPlayer < 6;

      c.wanderTimer -= delta;
      if (c.fleeing) {
        // Move directly away from the player
        const away = c.mesh.position.clone().sub(playerPos);
        away.y = 0;
        if (away.lengthSq() > 0.0001) away.normalize();
        c.wanderTarget = c.mesh.position.clone().add(away.multiplyScalar(6));
      } else if (c.wanderTimer <= 0) {
        c.wanderTimer = 2 + Math.random() * 3;
        const angle = Math.random() * Math.PI * 2;
        const dist = 3 + Math.random() * 6;
        c.wanderTarget = c.mesh.position.clone().add(
          new THREE.Vector3(Math.cos(angle) * dist, 0, Math.sin(angle) * dist)
        );
      }

      const toTarget = c.wanderTarget.clone().sub(c.mesh.position);
      toTarget.y = 0;
      const dist = toTarget.length();
      if (dist > 0.2) {
        toTarget.normalize();
        const step = Math.min(dist, c.speed * (c.fleeing ? 1.8 : 1) * delta);
        c.mesh.position.addScaledVector(toTarget, step);
        c.mesh.rotation.y = Math.atan2(toTarget.x, toTarget.z);
      }

      c.mesh.position.y = this.getGroundHeight(c.mesh.position.x, c.mesh.position.z)
        + this._chickenTemplate.userData.footOffset;
    }
  }

  /** Damages a chicken; returns true if it died (dropping raw meat is handled by caller) */
  hitChicken(chickenEntry, damage = 1) {
    if (!chickenEntry.alive) return false;
    chickenEntry.health -= damage;
    if (chickenEntry.health <= 0) {
      chickenEntry.alive = false;
      chickenEntry.mesh.visible = false;
      return true;
    }
    return false;
  }

  // ---------- House system ----------
  // Multi-tier house upgrades placed as a single structure at a chosen spot.
  // Tier 1: basic hut. Tier 2: adds a wooden floor. Tier 3: reinforced stone-trim house.

  /** Places a new tier-1 house at the given position, facing yaw. */
  placeHouse(position, yaw = 0) {
    const mesh = this._createHouseTier(1);
    mesh.position.copy(position);
    mesh.rotation.y = yaw;
    this.scene.add(mesh);
    this.collidables.push(mesh);

    const building = { type: 'house', tier: 1, mesh, position: position.clone(), yaw };
    this.buildings.push(building);
    return building;
  }

  /** Upgrades an existing house building to the next tier (rebuilds its mesh in place). */
  upgradeHouse(building) {
    if (building.tier >= 3) return false;
    const idx = this.collidables.indexOf(building.mesh);
    this.scene.remove(building.mesh);
    if (idx !== -1) this.collidables.splice(idx, 1);

    building.tier += 1;
    const mesh = this._createHouseTier(building.tier);
    mesh.position.copy(building.position);
    mesh.rotation.y = building.yaw;
    this.scene.add(mesh);
    this.collidables.push(mesh);
    building.mesh = mesh;
    return true;
  }

  /** Finds the nearest house building within range, or null */
  getNearestHouse(position, maxDist = 6) {
    let nearest = null;
    let nearestDist = maxDist;
    for (const b of this.buildings) {
      if (b.type !== 'house') continue;
      const d = position.distanceTo(b.position);
      if (d < nearestDist) {
        nearest = b;
        nearestDist = d;
      }
    }
    return nearest;
  }

  _createHouseTier(tier) {
    const group = new THREE.Group();
    const wallMat = new THREE.MeshStandardMaterial({
      color: tier >= 3 ? 0xb0b0ad : 0xc9a06a,
      roughness: 1,
    });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x8a3f2e, roughness: 1 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x7a7a76, roughness: 1 });

    const size = 6 + (tier - 1) * 1.5; // house grows with tier
    const wallHeight = 3 + (tier - 1) * 0.4;

    const base = new THREE.Mesh(new THREE.BoxGeometry(size, wallHeight, size), wallMat);
    base.position.y = wallHeight / 2;
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);

    const roof = new THREE.Mesh(new THREE.ConeGeometry(size * 0.8, 2.5, 4), roofMat);
    roof.position.y = wallHeight + 1.25;
    roof.rotation.y = Math.PI / 4;
    roof.castShadow = true;
    group.add(roof);

    const doorMat = new THREE.MeshStandardMaterial({ color: 0x4a2c17, roughness: 1 });
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2, 0.15), doorMat);
    door.position.set(0, 1, size / 2 + 0.05);
    group.add(door);

    if (tier >= 2) {
      // Wooden floor deck extending past the walls
      const floorMat = new THREE.MeshStandardMaterial({ color: 0x8a6339, roughness: 1 });
      const floor = new THREE.Mesh(new THREE.BoxGeometry(size + 2, 0.2, size + 2), floorMat);
      floor.position.y = 0.1;
      floor.receiveShadow = true;
      group.add(floor);
    }

    if (tier >= 3) {
      // Stone trim / foundation ring
      const trimGeo = new THREE.BoxGeometry(size + 0.4, 0.6, size + 0.4);
      const trim = new THREE.Mesh(trimGeo, trimMat);
      trim.position.y = 0.3;
      trim.castShadow = true;
      trim.receiveShadow = true;
      group.add(trim);

      // A small chimney
      const chimney = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 1.6, 8), trimMat);
      chimney.position.set(size * 0.25, wallHeight + 1.8, size * 0.25);
      group.add(chimney);
    }

    group.userData.buildingType = 'house';
    group.userData.tier = tier;
    return group;
  }

  // ---------- Campfire (for cooking raw meat) ----------

  placeCampfire(position, yaw = 0) {
    const mesh = this._createCampfire();
    mesh.position.copy(position);
    mesh.rotation.y = yaw;
    this.scene.add(mesh);
    this.collidables.push(mesh);
    const building = { type: 'campfire', mesh, position: position.clone(), yaw };
    this.buildings.push(building);
    return building;
  }

  getNearestCampfire(position, maxDist = 5) {
    let nearest = null;
    let nearestDist = maxDist;
    for (const b of this.buildings) {
      if (b.type !== 'campfire') continue;
      const d = position.distanceTo(b.position);
      if (d < nearestDist) {
        nearest = b;
        nearestDist = d;
      }
    }
    return nearest;
  }

  _createCampfire() {
    const group = new THREE.Group();
    const logMat = new THREE.MeshStandardMaterial({ color: 0x5a3a20, roughness: 1 });
    for (let i = 0; i < 4; i++) {
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.4, 6), logMat);
      log.rotation.z = Math.PI / 2;
      log.rotation.y = (Math.PI / 4) * i;
      log.position.y = 0.15;
      log.castShadow = true;
      group.add(log);
    }
    const fireMat = new THREE.MeshStandardMaterial({ color: 0xff8c2e, emissive: 0xff5500, emissiveIntensity: 1.2 });
    const fire = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.9, 8), fireMat);
    fire.position.y = 0.6;
    group.add(fire);

    const light = new THREE.PointLight(0xffa040, 1.5, 12, 2);
    light.position.y = 0.8;
    group.add(light);

    group.userData.buildingType = 'campfire';
    return group;
  }
}
