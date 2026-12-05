// One bit per button in an InputMask (AGENTS.md §2). Its own module so a phone controller can import it without the sim.
export const B = { L: 1, R: 2, U: 4, D: 8, JUMP: 16, ACT: 32, START: 64, REPORT: 128, PING: 256 } as const;
