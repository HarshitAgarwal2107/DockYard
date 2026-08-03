package com.dockyard.driver.route;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.stereotype.Component;

import java.util.*;

/**
 * LANE-CONSTRAINED ROUTING. A vehicle may only travel on lanes, so the route
 * is an A* path over a grid of the level's lane interiors (a cell is walkable
 * only if its centre lies inside some lane element). The grid path is then
 * string-pulled into a short polyline whose segments all stay within lanes.
 * Only the first/last hops (entrance -> lane, lane -> spot) leave the lane, as
 * a vehicle must to enter its bay.
 *
 * Used for BOTH the arrival route (entrance -> spot) and the exit route
 * (spot -> exit). Falls back to a straight segment when the level has no lanes
 * or the endpoints aren't lane-connected. Output contract is unchanged: an
 * ordered list of {x, y} waypoints in meters.
 */
@Component
public class RoutePlanner {

    private static final double GRID = 0.5;   // routing grid resolution, meters

    /** centre of a rotated rect element {x,y,w,h,rotation} */
    public static double[] centerOf(JsonNode el) {
        double rad = Math.toRadians(el.path("rotation").asDouble(0));
        double hw = el.path("w").asDouble(0) / 2, hh = el.path("h").asDouble(0) / 2;
        return new double[] {
                el.path("x").asDouble(0) + hw * Math.cos(rad) - hh * Math.sin(rad),
                el.path("y").asDouble(0) + hw * Math.sin(rad) + hh * Math.cos(rad)
        };
    }

    public static JsonNode levelByName(JsonNode blueprint, String name) {
        if (blueprint == null) return null;
        for (JsonNode lv : blueprint.path("levels")) {
            if (lv.path("name").asText().equals(name)) return lv;
        }
        return null;
    }

    /** entry point of the garage: the first entrance's centre (any level) */
    public static double[] entryPoint(JsonNode blueprint) {
        if (blueprint == null) return null;
        for (JsonNode lv : blueprint.path("levels")) {
            for (JsonNode el : lv.path("elements")) {
                if ("entrance".equals(el.path("type").asText())) return centerOf(el);
            }
        }
        return null;
    }

    private static double[] nearestOfType(JsonNode level, String type, double x, double y) {
        if (level == null) return null;
        double[] best = null;
        double bestD = Double.MAX_VALUE;
        for (JsonNode el : level.path("elements")) {
            if (!type.equals(el.path("type").asText())) continue;
            double[] c = centerOf(el);
            double d = Math.hypot(c[0] - x, c[1] - y);
            if (d < bestD) { bestD = d; best = c; }
        }
        return best;
    }

    /** arrival: entrance -> (lanes) -> spot */
    public List<Map<String, Double>> route(JsonNode blueprint, String levelName,
                                           double spotX, double spotY) {
        JsonNode level = levelByName(blueprint, levelName);
        double[] entry = nearestOfType(level, "entrance", spotX, spotY);
        if (entry == null) entry = new double[] { spotX - 6, spotY };
        return path(level, entry, new double[] { spotX, spotY });
    }

    /** exit: spot -> (lanes) -> nearest exit (entrance as fallback) */
    public List<Map<String, Double>> exitRoute(JsonNode blueprint, String levelName,
                                               double spotX, double spotY) {
        JsonNode level = levelByName(blueprint, levelName);
        double[] target = nearestOfType(level, "exit", spotX, spotY);
        if (target == null) target = nearestOfType(level, "entrance", spotX, spotY);
        if (target == null) target = new double[] { spotX + 6, spotY };
        return path(level, new double[] { spotX, spotY }, target);
    }

    /* ---------- lane geometry ---------- */

    private static List<JsonNode> lanes(JsonNode level) {
        List<JsonNode> out = new ArrayList<>();
        if (level == null) return out;
        for (JsonNode el : level.path("elements")) {
            if ("lane".equals(el.path("type").asText())) out.add(el);
        }
        return out;
    }

    /** is (x,y) inside any lane element (rotated rect, or merged polygon rings)? */
    private static boolean inLane(List<JsonNode> lanes, double x, double y) {
        for (JsonNode el : lanes) {
            JsonNode rings = el.path("rings");
            if ("polygon".equals(el.path("shape").asText()) && rings.isArray() && rings.size() > 0) {
                if (pointInRings(rings, x, y)) return true;
            } else if (rectContains(el, x, y)) {
                return true;
            }
        }
        return false;
    }

    private static boolean rectContains(JsonNode el, double x, double y) {
        double rad = Math.toRadians(el.path("rotation").asDouble(0));
        double cos = Math.cos(rad), sin = Math.sin(rad);
        double dx = x - el.path("x").asDouble(0), dy = y - el.path("y").asDouble(0);
        double lx = dx * cos + dy * sin;      // world -> element local (inverse rotation)
        double ly = -dx * sin + dy * cos;
        return lx >= 0 && lx <= el.path("w").asDouble(0) && ly >= 0 && ly <= el.path("h").asDouble(0);
    }

    /** even-odd point-in-polygon across all rings (outer + holes), world coords */
    private static boolean pointInRings(JsonNode rings, double x, double y) {
        boolean inside = false;
        for (JsonNode ring : rings) {
            int n = ring.size();
            for (int i = 0, j = n - 1; i < n; j = i++) {
                double xi = ring.get(i).get(0).asDouble(), yi = ring.get(i).get(1).asDouble();
                double xj = ring.get(j).get(0).asDouble(), yj = ring.get(j).get(1).asDouble();
                if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
            }
        }
        return inside;
    }

    /* ---------- the router ---------- */

    private List<Map<String, Double>> path(JsonNode level, double[] from, double[] to) {
        List<JsonNode> lanes = lanes(level);
        if (lanes.isEmpty()) return straight(from, to);   // nothing to route on

        // grid over the lanes' bounding box (+1 cell margin)
        double minX = Double.MAX_VALUE, minY = Double.MAX_VALUE, maxX = -Double.MAX_VALUE, maxY = -Double.MAX_VALUE;
        for (JsonNode el : lanes) {
            double[] b = laneBounds(el);
            minX = Math.min(minX, b[0]); minY = Math.min(minY, b[1]);
            maxX = Math.max(maxX, b[2]); maxY = Math.max(maxY, b[3]);
        }
        minX -= GRID; minY -= GRID; maxX += GRID; maxY += GRID;
        int cols = (int) Math.ceil((maxX - minX) / GRID);
        int rows = (int) Math.ceil((maxY - minY) / GRID);
        if (cols <= 0 || rows <= 0 || (long) cols * rows > 500_000) return straight(from, to);

        boolean[][] walk = new boolean[cols][rows];
        for (int i = 0; i < cols; i++)
            for (int j = 0; j < rows; j++)
                walk[i][j] = inLane(lanes, minX + (i + 0.5) * GRID, minY + (j + 0.5) * GRID);

        int[] start = nearestWalkable(walk, cols, rows, minX, minY, from);
        int[] goal  = nearestWalkable(walk, cols, rows, minX, minY, to);
        if (start == null || goal == null) return straight(from, to);

        List<int[]> cells = astar(walk, cols, rows, start, goal);
        if (cells == null) return straight(from, to);

        // grid cells -> world centres, then string-pull to lane-safe segments
        List<double[]> pts = new ArrayList<>();
        for (int[] c : cells) pts.add(new double[] { minX + (c[0] + 0.5) * GRID, minY + (c[1] + 0.5) * GRID });
        List<double[]> laneLine = simplify(pts, lanes);

        List<Map<String, Double>> wps = new ArrayList<>();
        wps.add(pt(from[0], from[1]));            // entrance / spot (off-lane endpoint)
        for (double[] p : laneLine) wps.add(pt(p[0], p[1]));
        wps.add(pt(to[0], to[1]));
        return dedupe(wps);
    }

    private static double[] laneBounds(JsonNode el) {
        JsonNode rings = el.path("rings");
        if ("polygon".equals(el.path("shape").asText()) && rings.isArray() && rings.size() > 0) {
            double minX = Double.MAX_VALUE, minY = Double.MAX_VALUE, maxX = -Double.MAX_VALUE, maxY = -Double.MAX_VALUE;
            for (JsonNode ring : rings)
                for (JsonNode p : ring) {
                    double x = p.get(0).asDouble(), y = p.get(1).asDouble();
                    minX = Math.min(minX, x); minY = Math.min(minY, y);
                    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
                }
            return new double[] { minX, minY, maxX, maxY };
        }
        // rotated rect: expand by the corners
        double x = el.path("x").asDouble(0), y = el.path("y").asDouble(0);
        double w = el.path("w").asDouble(0), h = el.path("h").asDouble(0);
        double rad = Math.toRadians(el.path("rotation").asDouble(0));
        double cos = Math.cos(rad), sin = Math.sin(rad);
        double minX = Double.MAX_VALUE, minY = Double.MAX_VALUE, maxX = -Double.MAX_VALUE, maxY = -Double.MAX_VALUE;
        double[][] corners = { {0, 0}, {w, 0}, {w, h}, {0, h} };
        for (double[] cn : corners) {
            double wx = x + cn[0] * cos - cn[1] * sin, wy = y + cn[0] * sin + cn[1] * cos;
            minX = Math.min(minX, wx); minY = Math.min(minY, wy);
            maxX = Math.max(maxX, wx); maxY = Math.max(maxY, wy);
        }
        return new double[] { minX, minY, maxX, maxY };
    }

    private static int[] nearestWalkable(boolean[][] walk, int cols, int rows,
                                         double minX, double minY, double[] p) {
        int bi = -1, bj = -1;
        double best = Double.MAX_VALUE;
        for (int i = 0; i < cols; i++)
            for (int j = 0; j < rows; j++) {
                if (!walk[i][j]) continue;
                double cx = minX + (i + 0.5) * GRID, cy = minY + (j + 0.5) * GRID;
                double d = Math.hypot(cx - p[0], cy - p[1]);
                if (d < best) { best = d; bi = i; bj = j; }
            }
        return bi < 0 ? null : new int[] { bi, bj };
    }

    private static List<int[]> astar(boolean[][] walk, int cols, int rows, int[] start, int[] goal) {
        double[][] g = new double[cols][rows];
        for (double[] row : g) Arrays.fill(row, Double.MAX_VALUE);
        int[][] cameX = new int[cols][rows], cameY = new int[cols][rows];
        for (int[] r : cameX) Arrays.fill(r, -1);
        g[start[0]][start[1]] = 0;
        // frontier of {i, j, f} ordered by f = g + heuristic
        PriorityQueue<double[]> pq = new PriorityQueue<>(Comparator.comparingDouble(a -> a[2]));
        pq.add(new double[] { start[0], start[1], h(start, goal) });
        int[][] dirs = { {1,0},{-1,0},{0,1},{0,-1},{1,1},{1,-1},{-1,1},{-1,-1} };
        while (!pq.isEmpty()) {
            double[] cur = pq.poll();
            int ci = (int) cur[0], cj = (int) cur[1];
            if (ci == goal[0] && cj == goal[1]) break;
            for (int[] d : dirs) {
                int ni = ci + d[0], nj = cj + d[1];
                if (ni < 0 || nj < 0 || ni >= cols || nj >= rows || !walk[ni][nj]) continue;
                if (d[0] != 0 && d[1] != 0) {   // no diagonal corner-cutting through non-lane
                    if (!walk[ci + d[0]][cj] || !walk[ci][cj + d[1]]) continue;
                }
                double step = (d[0] != 0 && d[1] != 0) ? Math.sqrt(2) : 1;
                double ng = g[ci][cj] + step;
                if (ng < g[ni][nj]) {
                    g[ni][nj] = ng; cameX[ni][nj] = ci; cameY[ni][nj] = cj;
                    pq.add(new double[] { ni, nj, ng + h(new int[]{ni,nj}, goal) });
                }
            }
        }
        if (g[goal[0]][goal[1]] == Double.MAX_VALUE) return null;
        LinkedList<int[]> pathCells = new LinkedList<>();
        int ci = goal[0], cj = goal[1];
        while (ci != -1) {
            pathCells.addFirst(new int[] { ci, cj });
            if (ci == start[0] && cj == start[1]) break;
            int pi = cameX[ci][cj], pj = cameY[ci][cj];
            ci = pi; cj = pj;
        }
        return pathCells;
    }

    private static double h(int[] a, int[] b) {
        return Math.hypot(a[0] - b[0], a[1] - b[1]);
    }

    /** greedy string-pull: keep the farthest next point still reachable by a
        straight segment that stays entirely within lanes */
    private static List<double[]> simplify(List<double[]> pts, List<JsonNode> lanes) {
        if (pts.size() <= 2) return pts;
        List<double[]> out = new ArrayList<>();
        int i = 0;
        out.add(pts.get(0));
        while (i < pts.size() - 1) {
            int j = pts.size() - 1;
            while (j > i + 1 && !segmentInLane(pts.get(i), pts.get(j), lanes)) j--;
            out.add(pts.get(j));
            i = j;
        }
        return out;
    }

    private static boolean segmentInLane(double[] a, double[] b, List<JsonNode> lanes) {
        double dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
        int steps = Math.max(2, (int) Math.ceil(dist / (GRID / 2)));
        for (int k = 0; k <= steps; k++) {
            double t = (double) k / steps;
            if (!inLane(lanes, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false;
        }
        return true;
    }

    private static List<Map<String, Double>> straight(double[] from, double[] to) {
        return dedupe(new ArrayList<>(List.of(pt(from[0], from[1]), pt(to[0], to[1]))));
    }

    private static List<Map<String, Double>> dedupe(List<Map<String, Double>> wps) {
        List<Map<String, Double>> clean = new ArrayList<>();
        for (Map<String, Double> p : wps) {
            if (clean.isEmpty()
                    || Math.hypot(p.get("x") - clean.get(clean.size() - 1).get("x"),
                                  p.get("y") - clean.get(clean.size() - 1).get("y")) > 0.3) {
                clean.add(p);
            }
        }
        if (clean.size() < 2) clean.add(wps.get(wps.size() - 1));
        return clean;
    }

    private static Map<String, Double> pt(double x, double y) {
        Map<String, Double> m = new LinkedHashMap<>();
        m.put("x", Math.round(x * 100) / 100.0);
        m.put("y", Math.round(y * 100) / 100.0);
        return m;
    }
}
