package com.gathin.cameratest;

import java.awt.*;
import java.awt.event.*;
import java.io.File;
import java.nio.file.Files;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import javax.swing.*;
import javax.swing.border.EmptyBorder;
import uk.co.caprica.vlcj.player.component.EmbeddedMediaPlayerComponent;

public final class Desktop extends JFrame {
    private final VivintClient client = new VivintClient();
    private final EmbeddedMediaPlayerComponent video = new EmbeddedMediaPlayerComponent();
    private final DefaultListModel<VivintClient.Camera> cameras = new DefaultListModel<>();
    private final DefaultListModel<VivintClient.History> events = new DefaultListModel<>();
    private final JList<VivintClient.Camera> cameraList = new JList<>(cameras);
    private final JList<VivintClient.History> eventList = new JList<>(events);
    private final JComboBox<String> quality = new JComboBox<>(new String[]{"SD", "HD"});
    private final JLabel status = new JLabel("Sign in to your Vivint account.");
    private final JLabel heading = new JLabel("VintLens");
    private final JCheckBox sound = new JCheckBox("Audio");
    private final JButton pause = new JButton("Pause / resume");
    private final JSlider seek = new JSlider(0, 1000);
    private final JLabel elapsed = new JLabel("0:00 / 0:00");
    private final AtomicBoolean open = new AtomicBoolean(true);
    private final DateTimeFormatter timestamp = DateTimeFormatter.ofPattern("MMM d, h:mm:ss a").withZone(ZoneId.systemDefault());
    private final Timer playbackClock;
    private boolean busy, updatingSeek;
    private File recording;
    private VivintClient.Camera current;
    private final File cache;

    private Desktop() throws Exception {
        super("VintLens");
        cache = Files.createTempDirectory("vintlens-").toFile();
        cache.deleteOnExit();
        setDefaultCloseOperation(DO_NOTHING_ON_CLOSE);
        setMinimumSize(new Dimension(800, 520));
        setSize(1100, 690);
        setLocationRelativeTo(null);
        heading.setFont(heading.getFont().deriveFont(Font.BOLD, 22f));
        getRootPane().setBorder(new EmptyBorder(12, 14, 10, 14));
        playbackClock = new Timer(400, e -> updatePlayback());
        playbackClock.start();
        addWindowListener(new WindowAdapter() {
            public void windowClosing(WindowEvent e) {
                open.set(false);
                playbackClock.stop();
                client.clear();
                stopPlayback();
                video.release();
                cache.delete();
                dispose();
                System.exit(0);
            }
        });
        login(false);
    }

    private void screen(JComponent body) {
        JPanel page = new JPanel(new BorderLayout(10, 10));
        page.add(heading, BorderLayout.NORTH);
        page.add(body, BorderLayout.CENTER);
        page.add(status, BorderLayout.SOUTH);
        setContentPane(page);
        revalidate();
        repaint();
    }

    private <T> void work(String label, Callable<T> action, Consumer<T> success) {
        if (busy) return;
        busy = true;
        status.setText(label);
        new SwingWorker<T, Void>() {
            protected T doInBackground() throws Exception { return action.call(); }
            protected void done() {
                busy = false;
                if (!open.get()) return;
                try {
                    T result = get();
                    status.setText("Ready");
                    success.accept(result);
                } catch (ExecutionException ex) {
                    Throwable cause = ex.getCause();
                    String msg = cause.getMessage();
                    // Only display known application messages, never exception URLs or credentials.
                    boolean safe = msg != null && msg.matches("(Account sign-in|Verification code|OAuth setup|Account discovery|Device discovery|Panel authorization|Token exchange): HTTP [0-9]{3}.*");
                    status.setText(safe ? msg : label + " failed. Check your connection or sign in again.");
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                }
            }
        }.execute();
    }

    private void login(boolean mfa) {
        heading.setText("VintLens");
        JPanel form = new JPanel();
        form.setLayout(new BoxLayout(form, BoxLayout.PAGE_AXIS));
        JTextField email = new JTextField(28);
        JPasswordField secret = new JPasswordField(28);
        if (!mfa) {
            form.add(new JLabel("Vivint email"));
            form.add(email);
        }
        form.add(new JLabel(mfa ? "Verification code" : "Password"));
        form.add(secret);
        JButton submit = new JButton(mfa ? "Verify" : "Sign in");
        submit.addActionListener(e -> {
            if (busy) return;
            String account = email.getText().trim();
            char[] chars = secret.getPassword();
            if (chars.length == 0 || (!mfa && account.isEmpty())) {
                Arrays.fill(chars, '\0');
                status.setText("Complete the sign-in fields.");
                return;
            }
            String value = new String(chars);
            Arrays.fill(chars, '\0');
            secret.setText("");
            work(mfa ? "Verifying code" : "Signing in", () -> {
                if (mfa) return client.verify(value);
                client.clear();
                return client.login(account, value);
            }, accepted -> {
                if (accepted) dashboard();
                else login(true);
            });
        });
        form.add(Box.createVerticalStrut(12));
        form.add(submit);
        if (mfa) form.add(button("Back to sign-in", () -> { client.clear(); login(false); }));
        JPanel center = new JPanel(new GridBagLayout());
        center.add(form);
        status.setText(mfa ? "Enter the code sent by Vivint." : "Use your Vivint account on your home network.");
        screen(center);
        getRootPane().setDefaultButton(submit);
        (mfa ? secret : email).requestFocusInWindow();
    }

    private JButton button(String label, Runnable action) {
        JButton b = new JButton(label);
        b.addActionListener(e -> { if (!busy) action.run(); });
        return b;
    }

    private JPanel listPage(JList<?> list, JButton... buttons) {
        list.setSelectionMode(ListSelectionModel.SINGLE_SELECTION);
        JPanel box = new JPanel(new BorderLayout());
        box.add(new JScrollPane(list), BorderLayout.CENTER);
        JPanel controls = new JPanel(new FlowLayout(FlowLayout.LEFT));
        for (JButton b : buttons) controls.add(b);
        box.add(controls, BorderLayout.SOUTH);
        return box;
    }

    private void dashboard() {
        getRootPane().setDefaultButton(null);
        JTabbedPane tabs = new JTabbedPane();
        cameraList.setCellRenderer(renderer(value -> ((VivintClient.Camera)value).name));
        eventList.setCellRenderer(renderer(value -> {
            VivintClient.History event = (VivintClient.History)value;
            return timestamp.format(Instant.ofEpochMilli(event.time)) + "  " + event.camera + "  " + event.kind;
        }));
        tabs.addTab("Cameras", listPage(cameraList, button("Watch live", this::watch), button("Refresh", this::loadCameras)));
        tabs.addTab("Activity", listPage(eventList, button("Play clip", this::playClip), button("Refresh", this::loadActivity)));
        tabs.addChangeListener(e -> { if (tabs.getSelectedIndex() == 1 && events.isEmpty()) loadActivity(); });
        JPanel viewing = new JPanel(new BorderLayout(4, 4));
        viewing.add(video, BorderLayout.CENTER);
        JPanel controls = new JPanel(new FlowLayout(FlowLayout.LEFT));
        controls.add(quality);
        controls.add(sound);
        if (sound.getActionListeners().length == 0)
            sound.addActionListener(e -> video.mediaPlayer().audio().setMute(!sound.isSelected()));
        if (quality.getActionListeners().length == 0)
            quality.addActionListener(e -> { if (current != null && !busy) watchCamera(current.key); });
        if (pause.getActionListeners().length == 0)
            pause.addActionListener(e -> video.mediaPlayer().controls().pause());
        controls.add(pause);
        seek.setPreferredSize(new Dimension(120, 24));
        if (seek.getClientProperty("vintlens.seek") == null) {
            seek.putClientProperty("vintlens.seek", true);
            seek.addChangeListener(e -> {
                if (!updatingSeek && recording != null && !seek.getValueIsAdjusting())
                    video.mediaPlayer().controls().setPosition(seek.getValue() / 1000f);
            });
        }
        controls.add(seek);
        controls.add(elapsed);
        controls.add(button("Stop", this::stopPlayback));
        controls.add(button("Sign out", () -> {
            stopPlayback();
            client.clear();
            cameras.clear();
            events.clear();
            sound.setSelected(false);
            login(false);
        }));
        viewing.add(controls, BorderLayout.SOUTH);
        JSplitPane split = new JSplitPane(JSplitPane.HORIZONTAL_SPLIT, tabs, viewing);
        split.setDividerLocation(285);
        screen(split);
        loadCameras();
    }

    private DefaultListCellRenderer renderer(java.util.function.Function<Object,String> label) {
        return new DefaultListCellRenderer() {
            public Component getListCellRendererComponent(JList<?> list, Object value, int index, boolean selected, boolean focus) {
                super.getListCellRendererComponent(list, value, index, selected, focus);
                putClientProperty("html.disable", Boolean.TRUE);
                setText(label.apply(value));
                setBorder(new EmptyBorder(7, 8, 7, 8));
                return this;
            }
        };
    }

    private void renew() throws Exception {
        if (client.accessUntil() <= System.currentTimeMillis() + 15000) client.renew();
    }

    private void loadCameras() {
        work("Loading cameras", () -> { renew(); return client.cameras(); }, list -> {
            cameras.clear();
            list.forEach(cameras::addElement);
            if (!list.isEmpty()) cameraList.setSelectedIndex(0);
            status.setText(list.size() + " cameras available");
        });
    }

    private void watch() {
        VivintClient.Camera selected = cameraList.getSelectedValue();
        if (selected != null) watchCamera(selected.key);
    }

    private void watchCamera(String key) {
        String requested = (String)quality.getSelectedItem();
        stopPlayback();
        work("Opening camera", () -> {
            renew();
            return client.cameras().stream().filter(c -> c.key.equals(key)).findFirst().orElseThrow();
        }, camera -> {
            VivintClient.Stream stream = camera.streams.stream().filter(s -> s.label.startsWith(requested)).findFirst().orElse(camera.streams.get(0));
            current = camera;
            video.mediaPlayer().media().play(stream.address, ":rtsp-tcp", ":network-caching=500",
                    ":rtsp-user=" + stream.username, ":rtsp-pwd=" + stream.password);
            video.mediaPlayer().audio().setMute(!sound.isSelected());
            heading.setText("Live  /  " + camera.name);
            status.setText("Connecting to " + camera.name + " (" + stream.label + ")");
        });
    }

    private void loadActivity() {
        work("Loading activity", () -> { renew(); return client.overview(false); }, overview -> {
            events.clear();
            overview.events.forEach(events::addElement);
            status.setText(overview.historyAvailable ? events.size() + " recent events" : "Activity is partially or temporarily unavailable.");
        });
    }

    private void playClip() {
        VivintClient.History event = eventList.getSelectedValue();
        if (event == null) return;
        if (event.kind.startsWith("System ")) {
            status.setText("This system event has no camera recording.");
            return;
        }
        stopPlayback();
        work("Opening recording", () -> {
            renew();
            return EventClip.download(client.resolveHistoryClip(event), cache, open::get);
        }, file -> {
            recording = file;
            recording.deleteOnExit();
            video.mediaPlayer().media().play(file.getAbsolutePath());
            video.mediaPlayer().audio().setMute(!sound.isSelected());
            heading.setText("Recording  /  " + event.camera + "  /  " + timestamp.format(Instant.ofEpochMilli(event.time)));
        });
    }

    private void stopPlayback() {
        video.mediaPlayer().controls().stop();
        if (recording != null) recording.delete();
        recording = null;
        current = null;
        heading.setText("VintLens");
        status.setText("Ready");
    }

    private static String duration(long ms) {
        long seconds = Math.max(0, ms) / 1000;
        return String.format("%d:%02d", seconds / 60, seconds % 60);
    }

    private void updatePlayback() {
        boolean clip = recording != null;
        pause.setVisible(clip);
        seek.setVisible(clip);
        elapsed.setVisible(clip);
        if (!clip && current == null) return;
        var state = video.mediaPlayer().status().state();
        if (!busy && state == uk.co.caprica.vlcj.player.base.State.ERROR) {
            status.setText("Playback failed. Try another quality or reopen the camera or recording.");
        } else if (!busy && state == uk.co.caprica.vlcj.player.base.State.PLAYING) {
            status.setText(clip ? "Playing recording" : "Live");
        }
        if (!clip) return;
        long length = video.mediaPlayer().status().length();
        long time = video.mediaPlayer().status().time();
        elapsed.setText(duration(time) + " / " + duration(length));
        if (!seek.getValueIsAdjusting()) {
            updatingSeek = true;
            seek.setValue(length > 0 ? (int)(1000L * time / length) : 0);
            updatingSeek = false;
        }
    }

    public static void main(String[] args) {
        if (args.length == 1 && args[0].equals("--smoke-test")) {
            try {
                SwingUtilities.invokeAndWait(() -> {
                    Desktop window;
                    try { window = new Desktop(); } catch (Exception e) { throw new IllegalStateException(e); }
                    window.dispatchEvent(new WindowEvent(window, WindowEvent.WINDOW_CLOSING));
                });
            } catch (Exception | LinkageError e) { System.exit(1); }
            return;
        }
        SwingUtilities.invokeLater(() -> {
            try {
                UIManager.setLookAndFeel(UIManager.getSystemLookAndFeelClassName());
                new Desktop().setVisible(true);
            } catch (Exception | LinkageError ex) {
                JOptionPane.showMessageDialog(null, "VintLens could not open its desktop player. Install 64-bit VLC 3 for Windows and reopen VintLens.", "VintLens", JOptionPane.ERROR_MESSAGE);
                System.exit(1);
            }
        });
    }
}
