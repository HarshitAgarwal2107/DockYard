package com.dockyard.driver.sim;

import com.dockyard.driver.model.DriverSession;
import org.springframework.stereotype.Component;

import java.security.SecureRandom;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.*;

/**
 * ============================================================================
 * TEMPORARY STAND-IN FOR THE REAL CAMERA / CV SERVICE.
 *
 * Everything "seen by a camera" in the driver journey is fabricated here and
 * ONLY here, shaped exactly like real CV output would be:
 *   - plate reads:            a plate string (readPlate)
 *   - position detections:    { plate, x, y, t }  appended per tick
 *
 * When the Python CV service exists, replace this component with a consumer
 * of its detection stream; DriverController and the web app read only the
 * session fields this class populates, so nothing else needs to change.
 * ============================================================================
 */
@Component
public class CameraFeedSimulator {

    private static final double SPEED_MPS = 1.4;      // slow parking-lot crawl
    private static final long TICK_MS = 180;          // ~5.5 detections/sec

    private static final String[] STATE_CODES =
            { "PB", "DL", "HR", "CH", "MH", "KA", "TN", "UP", "GJ", "RJ" };

    private final SecureRandom random = new SecureRandom();
    private final ScheduledExecutorService exec = Executors.newScheduledThreadPool(2, r -> {
        Thread t = new Thread(r, "camera-sim");
        t.setDaemon(true);
        return t;
    });
    private final Map<String, ScheduledFuture<?>> drives = new ConcurrentHashMap<>();

    /** Simulated entrance-camera ANPR read: dummy Indian-format plate. */
    public String readPlate() {
        return STATE_CODES[random.nextInt(STATE_CODES.length)]
                + String.format("%02d", 1 + random.nextInt(98))
                + (char) ('A' + random.nextInt(26)) + (char) ('A' + random.nextInt(26))
                + String.format("%04d", 1 + random.nextInt(9998));
    }

    /**
     * Drive the session's car along session.route, emitting a position
     * detection per tick, until the final waypoint is reached. Used for BOTH
     * the arrival drive (doneState=ARRIVED) and the exit drive
     * (doneState=DEPARTED) - the exit is just another route fed to the same
     * simulated camera feed. onDone (nullable) fires once at the end, after
     * the state flips to doneState.
     */
    public void startDrive(DriverSession session, String doneState, Runnable onDone) {
        stopDrive(session.getSessionId());
        final List<Map<String, Double>> route = session.getRoute();
        if (route == null || route.size() < 2) {
            session.setState(doneState);
            if (onDone != null) onDone.run();
            return;
        }

        // precompute cumulative segment lengths
        final double[] segLen = new double[route.size() - 1];
        double totalLen = 0;
        for (int i = 0; i < segLen.length; i++) {
            segLen[i] = Math.hypot(
                    route.get(i + 1).get("x") - route.get(i).get("x"),
                    route.get(i + 1).get("y") - route.get(i).get("y"));
            totalLen += segLen[i];
        }
        final double total = totalLen;
        final double[] travelled = { 0 };

        ScheduledFuture<?> f = exec.scheduleAtFixedRate(() -> {
            try {
                travelled[0] += SPEED_MPS * TICK_MS / 1000.0;
                boolean done = travelled[0] >= total;
                double d = Math.min(travelled[0], total);

                // locate the segment containing distance d
                int seg = 0;
                while (seg < segLen.length - 1 && d > segLen[seg]) { d -= segLen[seg]; seg++; }
                Map<String, Double> a = route.get(seg), b = route.get(seg + 1);
                double t = segLen[seg] < 1e-9 ? 1 : d / segLen[seg];
                double x = a.get("x") + (b.get("x") - a.get("x")) * t;
                double y = a.get("y") + (b.get("y") - a.get("y")) * t;
                double heading = Math.toDegrees(Math.atan2(
                        b.get("y") - a.get("y"), b.get("x") - a.get("x"))) + 90;

                // the "camera detection" - exactly what the CV feed would emit
                Map<String, Object> detection = new HashMap<>();
                detection.put("plate", session.getPlate());
                detection.put("x", Math.round(x * 100) / 100.0);
                detection.put("y", Math.round(y * 100) / 100.0);
                detection.put("t", System.currentTimeMillis());
                session.addDetection(detection);

                Map<String, Object> car = new HashMap<>();
                car.put("x", detection.get("x"));
                car.put("y", detection.get("y"));
                car.put("heading", Math.round(heading * 10) / 10.0);
                session.setCar(car);

                if (done) {
                    session.setState(doneState);
                    stopDrive(session.getSessionId());
                    if (onDone != null) onDone.run();
                }
            } catch (Exception e) {
                stopDrive(session.getSessionId());
            }
        }, 0, TICK_MS, TimeUnit.MILLISECONDS);

        drives.put(session.getSessionId(), f);
    }

    public void stopDrive(String sessionId) {
        ScheduledFuture<?> f = drives.remove(sessionId);
        if (f != null) f.cancel(false);
    }
}
