/**
 * The rooms of the building — src/rooms.ts — and the roles that work in
 * them: every room the code names has art on disk, every room has a way in,
 * and a role with a room of its own is seated there.
 */

import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOMS, roomForRole, findRoomPath, getConnectedRooms } from '../src/rooms'
import { reduceOffice, initialOfficeState, MAIN_ROOM, type OfficeEnv } from '../src/officeReducer'
import { createAgent } from '../src/agentManager'
import { BOSS_ID, CLAUDE_ID } from '../src/officeReducer'
import { AGENT_CONFIGS } from '../src/types'

const T0 = 1_000_000

function env(over: Partial<OfficeEnv> = {}): OfficeEnv {
  return { now: T0, live: true, computePath: () => [], random: () => 0.5, ...over }
}

describe('the rooms', () => {
  it('every room the code names has its background art on disk', () => {
    const root = join(__dirname, '..', 'public')
    for (const room of Object.values(ROOMS)) {
      for (const phase of ['day', 'night'] as const) {
        const file = join(root, room.background[phase].replace(/^\//, ''))
        expect(existsSync(file), `${room.id} ${phase} background: ${file}`).toBe(true)
      }
    }
  })

  it('every room has a door, an entry point and at least one spot to sit', () => {
    for (const room of Object.values(ROOMS)) {
      expect(room.entryPoint, room.id).toBeTruthy()
      expect(room.agentSpots.length, room.id).toBeGreaterThan(0)
      expect(room.connections.length, room.id).toBeGreaterThan(0)
      // The entry point is a spot agents can stand on
      expect(
        room.agentSpots.some(s => Math.abs(s.x - room.entryPoint.x) < 25 && Math.abs(s.y - room.entryPoint.y) < 25),
        `${room.id} entry point is not near a spot`,
      ).toBe(true)
    }
  })

  it('every room is reachable from the main office', () => {
    for (const id of Object.keys(ROOMS)) {
      const path = findRoomPath('main-office', id as never)
      expect(path[0]).toBe('main-office')
      expect(path[path.length - 1]).toBe(id)
    }
  })

  it('the data lab hangs off the main office', () => {
    expect(getConnectedRooms('main-office')).toContain('data-lab')
    expect(getConnectedRooms('data-lab')).toContain('main-office')
    expect(ROOMS['data-lab'].width).toBeGreaterThan(ROOMS['main-office'].width)
    expect(ROOMS['data-lab'].height).toBeGreaterThan(ROOMS['main-office'].height)
  })
})

describe('roles with a room of their own', () => {
  it('the data engineer works in the data lab, everyone else in the main office', () => {
    expect(roomForRole('data-engineer')).toBe('data-lab')
    expect(roomForRole('debugger')).toBe('main-office')
    expect(roomForRole('assistant')).toBe('main-office')
  })

  it('the data engineer is registered in both tables', () => {
    expect(AGENT_CONFIGS['data-engineer']).toBeTruthy()
    expect(AGENT_CONFIGS['data-engineer'].title).toBeTruthy()
    expect(AGENT_CONFIGS['data-engineer'].emoji).toBeTruthy()
  })

  it('a data engineer spawns into the data lab, at one of its desks', () => {
    const state = initialOfficeState([], T0)
    const { state: after } = reduceOffice(
      state,
      { type: 'agent_spawned', agent: { id: 'de-1', name: 'Data Eng', role: 'data-engineer', task: 'backfill' } },
      env(),
    )
    const agent = after.agents.find(a => a.id === 'de-1')
    expect(agent).toBeTruthy()
    expect(agent!.room).toBe('data-lab')
    expect(agent!.assignedRoom).toBe('data-lab')
    expect(agent!.assignedSpotId).toMatch(/^lab-/)
    // and their desk is a spot of that room
    expect(ROOMS['data-lab'].agentSpots.some(s => s.id === agent!.assignedSpotId)).toBe(true)
  })

  it('a data engineer leaves through the lab door, not the main office door', () => {
    const spot = ROOMS['data-lab'].agentSpots.find(s => s.type === 'desk')!
    const agent = createAgent({ id: 'de-2', name: 'Data Eng', role: 'data-engineer', spot, hiredAt: T0, room: 'data-lab' })
    expect(agent.room).toBe('data-lab')
    expect(agent.position.x).toBeCloseTo(ROOMS['data-lab'].entryPoint.x, 5)
    expect(agent.position.y).toBeCloseTo(ROOMS['data-lab'].entryPoint.y, 5)
  })

  it('the main office staff stays in the main office', () => {
    const state = initialOfficeState([], T0)
    expect(state.agents).toBeTruthy()
    const boss = createAgent({
      id: BOSS_ID, name: 'Boss', role: 'boss',
      spot: MAIN_ROOM.agentSpots.find(s => s.id === 'spot-1')!, hiredAt: T0,
    })
    expect(boss.room).toBe('main-office')
    expect(CLAUDE_ID).toBeTruthy()
  })
})
