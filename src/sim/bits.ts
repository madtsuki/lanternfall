// One bit per button in an InputMask (AGENTS.md §2). Its own module so a phone controller can import it without the sim.
export const B = { L: 1, R: 2, U: 4, D: 8, JUMP: 16, ACT: 32, START: 64, REPORT: 128, PING: 256, AL: 512, AR: 1024, AU: 2048, AD: 4096 } as const;
/** the aim bits: a direction to attack in that is separate from moving (phone drag-to-aim, gamepad right stick) */
export const AIM = B.AL | B.AR | B.AU | B.AD;
