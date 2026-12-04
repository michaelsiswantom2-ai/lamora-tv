package com.lamorasagan.tv;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.media.tv.TvContract;
import android.media.tv.TvInputInfo;
import android.media.tv.TvInputManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/**
 * Thin native shell for the hotel TV page: a full-screen WebView registered as the TV's Home app,
 * with a small JavaScript bridge (window.Android) for launching apps, HDMI inputs and system screens.
 *
 * Memory policy for 1 GB TVs: the WebView (and its renderer process, 100+ MB) exists only while this
 * screen is visible. When a guest opens Netflix / YouTube / an HDMI input, onStop() destroys it and the
 * whole memory budget goes to the app in front; onStart() rebuilds it (about a second) when the guest
 * returns. The only thing kept on disk is the HTTP cache, which holds the dish photos from the hotel server (small JPEGs that never
 * change, named from their content); every server answer that is not a photo says no-store. Do-Not-Disturb is the one piece of page state that survives.
 */
public class MainActivity extends Activity {

    /** Bundled page (works offline). For remote updates point this at your own HTTPS server, or set it
     *  per TV:  --es url https://tv.example.com/   (see README). */
    private static final String BUNDLED = "file:///android_asset/index.html";
    private static final String DEFAULT_URL = BUNDLED;

    /** System screens a guest may open from the "Android TV" dialog. Empty = staff only.
     *  Any Settings sub-page lets a guest navigate up to the full Settings app, so add entries such as
     *  "bluetooth" or "display" only if you accept that. Staff mode (--ez staff true) allows everything. */
    private static final Set<String> GUEST_ALLOWED = new HashSet<>();

    private FrameLayout root;
    private WebView web;            // null while the screen is not visible
    private SharedPreferences prefs;
    private boolean started;        // between onStart and onStop
    private int crashes;            // renderer crashes in the last minute
    private long crashAt;
    private TextView notice;        // shown instead of a crash loop

    /** Preferences the page may read through Android.cfg(). */
    private static final Set<String> READABLE = new HashSet<>(java.util.Arrays.asList(
            "api", "token", "theme", "lang", "seen", "wifipass", "depart", "stay", "welcome"));
    /** Cleared by "--ez reset true" (check-out): everything that belongs to one guest. The room, the server and the token stay. */
    private static final String[] GUEST_KEYS = {"guest", "sal", "dnd", "wifipass", "depart", "theme", "lang", "seen", "stay", "welcome"};

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Test builds only (Android Studio's Run, the "debug" APK): the page can be inspected from a computer with Chrome at
        // chrome://inspect while the TV is connected over adb. Never in the release APK the guests get.
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        prefs = getSharedPreferences("hoteltv", MODE_PRIVATE);
        saveExtras(getIntent());
        root = new FrameLayout(this);
        root.setBackgroundColor(0xFF000000);
        setContentView(root);
    }

    @Override
    protected void onStart() {
        super.onStart();
        started = true;
        crashes = 0;
        if (web == null) openPage();
    }

    @Override
    protected void onStop() {
        started = false;
        closePage();
        super.onStop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.requestFocus();
    }

    // ---- the page ---------------------------------------------------------------------------------

    private void openPage() {
        WebView w = new WebView(this);
        w.setBackgroundColor(0xFF000000);
        w.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        w.setVerticalScrollBarEnabled(false);
        w.setHorizontalScrollBarEnabled(false);
        w.setLongClickable(false);
        w.setHapticFeedbackEnabled(false);
        w.setOnLongClickListener(v -> true);

        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(false);          // the page keeps no data in the browser
        s.setTextZoom(100);                     // ignore the TV's font-scale setting: the layout is sized for 720p
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);   // dish photos come from the server with a one-year 'immutable' header: fetched once, then from the TV's own cache (also after the WebView is rebuilt)

        w.addJavascriptInterface(new Bridge(), "Android");
        w.setWebViewClient(new WebViewClient() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // The renderer was killed (usually low memory). Rebuild after a short pause; if it keeps dying,
                // stop and say so instead of looping forever.
                root.post(() -> {
                    closePage();
                    if (isFinishing() || !started) return;
                    long now = SystemClock.uptimeMillis();
                    if (now - crashAt > 60000) crashes = 0;
                    crashAt = now;
                    if (++crashes > 3) {
                        showNotice("This screen needs a restart.\nPlease press Home, or call reception.");
                        return;
                    }
                    root.postDelayed(() -> {
                        if (web == null && started && !isFinishing()) openPage();
                    }, 3000);
                });
                return true;
            }

            // A remote page that cannot be loaded (server down, no network) must never leave a blank screen:
            // fall back to the page bundled in the app, which works offline.
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) fallback(view);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse res) {
                if (req.isForMainFrame() && res.getStatusCode() >= 400) fallback(view);
            }
        });

        if (notice != null) {
            root.removeView(notice);
            notice = null;
        }
        root.addView(w, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web = w;
        w.loadUrl(buildUrl(false));
        w.requestFocus();
    }

    private void closePage() {
        WebView w = web;
        if (w == null) return;
        web = null;
        root.removeView(w);
        w.stopLoading();
        if (isRemote()) w.clearCache(true);     // never leave downloaded pages or media on the 8 GB flash
        w.destroy();
    }

    private void fallback(WebView w) {
        if (isRemote() && w == web) w.loadUrl(buildUrl(true));
    }

    private void showNotice(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(0xFFFFFFFF);
        t.setTextSize(24);
        t.setGravity(Gravity.CENTER);
        notice = t;
        root.addView(t, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private boolean isRemote() {
        return !prefs.getString("url", DEFAULT_URL).startsWith("file:");
    }

    private String buildUrl(boolean bundled) {
        Uri.Builder b = Uri.parse(bundled ? BUNDLED : prefs.getString("url", DEFAULT_URL)).buildUpon();
        for (String k : new String[]{"room", "guest", "sal"}) {
            String v = prefs.getString(k, "");
            if (!v.isEmpty()) b.appendQueryParameter(k, v);
        }
        b.appendQueryParameter("kiosk", "1");
        if (prefs.getBoolean("dnd", false)) b.appendQueryParameter("dnd", "1");
        return b.build().toString();
    }

    /** Only https pages may be loaded or called (plain http could be read or changed on the guest network).
     *  http://localhost is allowed so you can test against a server on a PC through adb reverse. */
    private static boolean safeUrl(String u, boolean allowBundled) {
        if (u == null) return false;
        if (allowBundled && BUNDLED.equals(u)) return true;
        return u.startsWith("https://") || u.startsWith("http://localhost:") || u.startsWith("http://127.0.0.1:")
                || u.startsWith("http://localhost/") || u.startsWith("http://127.0.0.1/");
    }

    private static String clean(String v, int max) {
        if (v == null) return "";
        v = v.replaceAll("[\\p{Cntrl}]", "").trim();
        return v.length() > max ? v.substring(0, max) : v;
    }

    /** Provisioning over adb:  am start -n com.lamorasagan.tv/.MainActivity --es room 0516 ...
     *  --ez reset true  clears the previous guest (name, DND, Wi-Fi password, departure date, theme, language, read messages). */
    private boolean saveExtras(Intent i) {
        if (i == null) return false;
        SharedPreferences.Editor e = prefs.edit();
        boolean changed = false;
        if (i.getBooleanExtra("reset", false)) {
            for (String k : GUEST_KEYS) e.remove(k);
            changed = true;
        }
        for (String k : new String[]{"room", "guest", "sal", "lang", "theme", "wifipass", "depart"}) {
            if (i.hasExtra(k)) {
                e.putString(k, clean(i.getStringExtra(k), 40));
                changed = true;
            }
        }
        for (String k : new String[]{"url", "api"}) {
            if (i.hasExtra(k)) {
                String v = clean(i.getStringExtra(k), 300);
                if (v.isEmpty()) e.remove(k);
                else if (safeUrl(v, "url".equals(k))) e.putString(k, v);
                // anything else (http://example, javascript:, content:) is ignored on purpose
                changed = true;
            }
        }
        if (i.hasExtra("token")) {
            e.putString("token", clean(i.getStringExtra("token"), 200));
            changed = true;
        }
        for (String k : new String[]{"staff", "dnd"}) {
            if (i.hasExtra(k)) {
                e.putBoolean(k, i.getBooleanExtra(k, false));
                changed = true;
            }
        }
        // commit(), not apply(): provisioning must survive a TV that is unplugged or force-stopped right after it (rare, small write)
        if (changed) e.commit();
        return changed;
    }

    private boolean isStaff() {
        return prefs.getBoolean("staff", false);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        boolean provisioned = saveExtras(intent);
        if (web == null) return;                   // screen not visible: onStart() builds the page with the new settings
        if (provisioned) {
            web.loadUrl(buildUrl(false));          // provisioning: reload with the new settings
        } else {
            web.evaluateJavascript("window.dispatchEvent(new Event('hotel-home'))", null);   // Home key
        }
    }

    /** Back never leaves the launcher: the page decides what Back means (close dialog / go home). */
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        if (e.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            if (e.getAction() == KeyEvent.ACTION_UP && web != null) {
                web.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))", null);
            }
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    /** window.Android.* : only call this from pages you control. */
    private class Bridge {

        /** Launch intent for the first installed package in a comma-separated list, or null. */
        private Intent appIntent(String pkgs) {
            if (pkgs == null) return null;
            PackageManager pm = getPackageManager();
            for (String p : pkgs.split(",")) {
                p = p.trim();
                if (p.isEmpty()) continue;
                Intent i = pm.getLeanbackLaunchIntentForPackage(p);
                if (i == null) i = pm.getLaunchIntentForPackage(p);
                if (i != null) return i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            }
            return null;
        }

        /** Start an installed TV app by package name, e.g. com.netflix.ninja (a comma-separated list tries each in turn). */
        @JavascriptInterface
        public boolean launch(String pkgs) {
            final Intent go = appIntent(pkgs);
            if (go == null) return false;
            runOnUiThread(() -> {
                try {
                    startActivity(go);
                } catch (Exception ignored) {
                    // the TV refused: the guest stays on Home instead of the launcher crashing
                }
            });
            return true;
        }

        /** The TV's own Live TV app: the system channel list first, then the packages given (comma separated). Null if the TV has none. */
        private Intent liveIntent(String pkgs) {
            PackageManager pm = getPackageManager();
            Intent v = new Intent(Intent.ACTION_VIEW, TvContract.Channels.CONTENT_URI).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ResolveInfo r = pm.resolveActivity(v, 0);
            // "android" is the system chooser: nothing on this TV really handles the channel list
            if (r != null && r.activityInfo != null && !"android".equals(r.activityInfo.packageName)) return v;
            if (pkgs != null) {
                for (String p : pkgs.split(",")) {
                    p = p.trim();
                    if (p.isEmpty()) continue;
                    Intent i = pm.getLeanbackLaunchIntentForPackage(p);
                    if (i == null) i = pm.getLaunchIntentForPackage(p);
                    if (i != null) return i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                }
            }
            return null;
        }

        /** True if openLive can open something. */
        @JavascriptInterface
        public boolean hasLive(String pkgs) {
            return liveIntent(pkgs) != null;
        }

        /** Open the TV's own Live TV app. */
        @JavascriptInterface
        public boolean openLive(String pkgs) {
            final Intent go = liveIntent(pkgs);
            if (go == null) return false;
            runOnUiThread(() -> {
                try {
                    startActivity(go);
                } catch (Exception ignored) {
                    // the TV refused: the guest stays on Home
                }
            });
            return true;
        }

        /** HDMI / pass-through inputs as JSON: [{"id":"...","label":"HDMI 1"}]. */
        @JavascriptInterface
        public String inputs() {
            JSONArray out = new JSONArray();
            try {
                TvInputManager tim = (TvInputManager) getSystemService(Context.TV_INPUT_SERVICE);
                if (tim != null) {
                    for (TvInputInfo info : tim.getTvInputList()) {
                        if (!info.isPassthroughInput()) continue;
                        JSONObject o = new JSONObject();
                        o.put("id", info.getId());
                        CharSequence label = info.loadLabel(MainActivity.this);
                        o.put("label", label == null ? info.getId() : label.toString());
                        out.put(o);
                    }
                }
            } catch (Exception ignored) {
                // no TV input framework on this device: return what we have (usually an empty list)
            }
            return out.toString();
        }

        /** Switch to an input returned by inputs(). */
        @JavascriptInterface
        public boolean openInput(String id) {
            try {
                final Intent go = new Intent(Intent.ACTION_VIEW, TvContract.buildChannelUriForPassthroughInput(id))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                runOnUiThread(() -> {
                    try {
                        startActivity(go);
                    } catch (Exception ignored) {
                        // no app on this TV handles pass-through inputs
                    }
                });
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** Settings the page may read (api, token, theme, lang, seen, wifipass, depart) plus "version". Kept out of the page URL. */
        @JavascriptInterface
        public String cfg(String key) {
            if ("version".equals(key)) {
                try {
                    PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                    return pi.versionName == null ? "" : pi.versionName;
                } catch (Exception e) {
                    return "";
                }
            }
            if (!READABLE.contains(key)) return "";
            return prefs.getString(key, "");
        }

        /** The page may keep the guest's own choices (theme, language, last read message) and what the hotel server says about the stay
         *  (name, salutation, departure date, welcome text, stay id) so they survive the page being rebuilt. Anything else is ignored. */
        @JavascriptInterface
        public void setPref(String key, String value) {
            if (key == null || value == null) return;
            boolean ok = ("theme".equals(key) && value.matches("auto|light|dark"))
                    || ("lang".equals(key) && value.matches("en|id"))
                    || ("seen".equals(key) && value.matches("[0-9]{1,12}"))
                    || ("stay".equals(key) && value.matches("[a-z0-9]{0,16}"))
                    || ("depart".equals(key) && value.matches("([0-9]{4}-[0-9]{2}-[0-9]{2})?"))
                    || (("guest".equals(key) || "sal".equals(key)) && value.length() <= 60 && value.matches("[\\p{L}\\p{N} .'\u2019-]*"))
                    || ("welcome".equals(key) && value.length() <= 200 && !java.util.regex.Pattern.compile("\\p{Cntrl}").matcher(value).find());
            if (ok) prefs.edit().putString(key, value).apply();
        }

        /** Last good copy of what the hotel server sent (menu, hotel content), as JSON, so a TV that starts while the server is down is not empty. */
        @JavascriptInterface
        public void setCache(String name, String json) {
            if (name == null || json == null || !name.matches("menu|content") || json.length() > 150000) return;
            prefs.edit().putString("cache_" + name, json).apply();
        }

        @JavascriptInterface
        public String getCache(String name) {
            return name != null && name.matches("menu|content") ? prefs.getString("cache_" + name, "") : "";
        }

        /** Reload the page with the saved settings (the front desk can ask a TV to do this from the Rooms page). */
        @JavascriptInterface
        public void reload() {
            runOnUiThread(() -> {
                if (web != null) web.loadUrl(buildUrl(false));
            });
        }

        /** Is this app installed? The page hides tiles for apps that are missing. */
        @JavascriptInterface
        public boolean installed(String pkg) {
            return appIntent(pkg) != null;
        }

        /** True when this TV was provisioned with --ez staff true (shows every system shortcut). */
        @JavascriptInterface
        public boolean isStaff() {
            return MainActivity.this.isStaff();
        }

        /** The page reports Do-Not-Disturb so it can be restored after the page is rebuilt. */
        @JavascriptInterface
        public void setDnd(boolean on) {
            prefs.edit().putBoolean("dnd", on).apply();
        }

        /** kind: settings | network | bluetooth | display | apps. Staff only unless listed in GUEST_ALLOWED. */
        @JavascriptInterface
        public boolean openSystem(String kind) {
            if (!MainActivity.this.isStaff() && !GUEST_ALLOWED.contains(kind)) return false;
            final String action;
            switch (kind) {
                case "settings":  action = Settings.ACTION_SETTINGS; break;
                case "network":   action = Settings.ACTION_WIFI_SETTINGS; break;
                case "bluetooth": action = Settings.ACTION_BLUETOOTH_SETTINGS; break;
                case "display":   action = Settings.ACTION_DISPLAY_SETTINGS; break;
                case "apps":      action = Settings.ACTION_APPLICATION_SETTINGS; break;
                default: return false;
            }
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception ignored) {
                    // this TV has no such settings screen
                }
            });
            return true;
        }
    }
}
