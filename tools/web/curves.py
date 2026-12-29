"""Get back the numbers that tools/trace/smooth.py fitted, from the points it saved.

smooth.py fits every strand as a clamped uniform cubic B-spline with a control
point every ~6 px, and the haze as a 23x40 grid. The traces hold what comes out
of those: a vertex every ~2 px, and the grid enlarged to 68x120. That is about
four times as many numbers, so tools/web/pack_traces.py stores the fitted ones
and web/webgl2/pack.js works out the rest.

Nothing is approximated: a least-squares fit with the right number of control
points hits all the vertices, and any other number misses. A strand or haze for
which that fails, such as one from tools/trace/fit.py, is stored as it is.
"""
import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")   # small matrices: threads only get in each other's way
import numpy as np  # noqa: E402

TOL = 1e-3            # largest miss for a strand to count as the spline, px (and units of b and u)
ROUNDING = 1.5e-4   # a miss this small comes from the traces' float32
RATIO = 2.77          # vertices per control point, roughly: where to start looking
HAZE_GRID = (23, 40)  # HAZE_CELL = 24 px in smooth.py
HAZE_TOL = 5e-5       # a fifth of a step of the pack


def basis(n, m, rows):
    """B-spline basis of vertices `rows` out of m, for the control points they touch out of n (n >= 4)."""
    s = rows * (n - 3) / (m - 1)
    j = np.minimum((rows * (n - 3)) // (m - 1), n - 4)
    knots = np.clip(np.arange(n + 4) - 3, 0, n - 3).astype(float)
    W = np.ones((len(rows), 1))
    for d in range(1, 4):
        N = np.zeros((len(rows), d + 1))
        for i in range(d):
            a, b = knots[j + 4 - d + i], knots[j + 4 + i]
            w = W[:, i] / (b - a)
            N[:, i] += (b - s) * w
            N[:, i + 1] += (s - a) * w
        W = N
    B = np.zeros((len(rows), j[-1] - j[0] + 4))
    B[np.arange(len(rows))[:, None], j[:, None] - j[0] + np.arange(4)] = W
    return B


def solve(v, n, m):
    """Control points that fit v, the first len(v) of m vertices, and the largest miss."""
    B = basis(n, m, np.arange(len(v)))
    G = B.T @ B
    G[np.diag_indices(len(G))] += 1e-9
    C = np.linalg.solve(G, B.T @ v)
    return C, np.abs(B @ C - v).max()


def best_of(v, pairs, windows):
    """The (n, m) that fits best: all are tried on a short stretch, the best few on longer ones.
    Of those that fit to rounding, the fewest points: twice as many fit too."""
    def rank(p, miss):
        return max(miss, ROUNDING), p[0]
    for w in windows:
        pairs = sorted(pairs, key=lambda p: rank(p, solve(v[:w], *p)[1]))[:6]
    best = None, np.inf
    for p in pairs:
        c, miss = solve(v, *p)
        if miss < best[1]:
            best = (c, *p), miss
        if miss < ROUNDING:
            break
    return best


def strand_curve(v):
    """v [vertices, 4] -> (control points [n, 4], m, skip): v is m spline points less the first
    `skip` and any after them, because smooth.py cuts strands off past the picture's edges."""
    l = len(v)
    if 4 < l < 8:                                   # detail.py's shortest lines: 4 control points
        c, miss = solve(v, 4, l)
        if miss < TOL:
            return c, l, 0
    if l >= 8:
        near = lambda m, r: range(max(4, int(m / RATIO * (1 - r)) - 3), min(m - 1, int(m / RATIO * (1 + r)) + 4) + 1)
        (c, _, m), miss = best_of(v, [(n, l) for n in near(l, 0.35)], (64,))
        if miss < TOL:
            return c, m, 0
        # Cut off at the right edge, or at the left one. The start shows the vertices per control
        # point, which many pairs (n, m) share, so go from a coarse choice of ratios to a fine one.
        for back in (False, True):
            q = v[::-1] if back else v
            pairs = sorted(((n, m) for m in range(l + 1, l + 80) for n in near(m, 0.35)), key=lambda p: (p[0] - 3) / (p[1] - 1))
            ratio = np.array([(n - 3) / (m - 1) for n, m in pairs])
            some = pairs[::max(1, len(pairs) // 150)]
            for w, step in ((24, 0.012), (60, 0.0015)):
                top = sorted(some, key=lambda p: solve(q[:w], *p)[1])[:4]
                close = np.min([np.abs(ratio - (n - 3) / (m - 1)) for n, m in top], 0) < step
                some = [pairs[i] for i in np.nonzero(close)[0]]
                some = some[::max(1, len(some) // 200)]
            (c, n, m), miss = best_of(q, some, (120,))
            if miss < TOL:                               # fewer control points than n if the cut took whole ones
                c = np.concatenate([c, np.repeat(c[-1:], n - len(c), 0)])
                return (c[::-1], m, m - l) if back else (c, m, 0)
        (c, _, m), miss = best_of(v, [(n, l) for n in range(4, l)], (64,))
        if miss < TOL:
            return c, m, 0
    return v, l, 0


def cubic(x, A=-0.75):
    x = np.abs(x)
    return np.where(x <= 1, ((A + 2) * x - (A + 3)) * x * x + 1, np.where(x < 2, ((A * x - 5 * A) * x + 8 * A) * x - 4 * A, 0))


def enlarge(a, b):
    """[b, a] matrix of PyTorch's bicubic interpolation from a to b samples."""
    M = np.zeros((b, a))
    s = (np.arange(b) + 0.5) * a / b - 0.5
    f = np.floor(s).astype(int)
    for i in range(-1, 3):
        np.add.at(M, (np.arange(b), np.clip(f + i, 0, a - 1)), cubic(s - f - i))
    return M


def lit_rows(haze):
    """(first, end) row of the haze that isn't 0."""
    rows = np.nonzero(haze.reshape(len(haze), -1).max(1) > 0)[0]
    return (int(rows[0]), int(rows[-1]) + 1) if len(rows) else (0, 0)


def haze_controls(haze, r0, r1):
    """The grid that smooth.py enlarged to `haze`, which is 0 outside rows r0..r1; or `haze` if there is none."""
    h = haze.astype(float)
    if r0 == r1:
        return np.zeros(HAZE_GRID)
    h = h[r0:r1]
    U, V = enlarge(HAZE_GRID[0], haze.shape[0])[r0:r1], enlarge(HAZE_GRID[1], haze.shape[1])
    P, Q = np.linalg.pinv(U, rcond=1e-6), np.linalg.pinv(V)
    full = h
    for _ in range(3000):                    # values that were cut off at 0 were at or below it
        c = np.maximum(P @ full @ Q.T, 0)    # they came from softplus: never negative
        out = U @ c @ V.T
        if np.abs(np.maximum(out, 0) - h).max() < HAZE_TOL:
            return c
        full = np.where(h <= 0, np.minimum(out, 0), h)
    return haze.astype(float)
