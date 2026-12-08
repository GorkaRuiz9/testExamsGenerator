package es.testgen.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Envoltorio de la app web: sirve web/ y preguntas/ desde los assets del APK
 * bajo un origen https fijo, para que fetch(), los módulos ES y localStorage
 * funcionen igual que en el navegador y el progreso sobreviva a las actualizaciones.
 */
public class MainActivity extends Activity {
    private static final String HOST = "testgen.local";
    private static final String INICIO = "https://" + HOST + "/web/index.html";

    private WebView web;

    @Override
    protected void onCreate(Bundle guardado) {
        super.onCreate(guardado);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.setWebViewClient(new Cliente());
        setContentView(web);
        if (guardado == null || web.restoreState(guardado) == null) web.loadUrl(INICIO);
    }

    @Override
    protected void onSaveInstanceState(Bundle estado) {
        super.onSaveInstanceState(estado);
        web.saveState(estado);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    private class Cliente extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            String ruta = u.getPath() == null ? "" : u.getPath();
            while (ruta.startsWith("/")) ruta = ruta.substring(1);
            if (ruta.isEmpty() || ruta.endsWith("/")) ruta += "index.html";
            Map<String, String> cab = new HashMap<>();
            cab.put("Cache-Control", "no-store");
            try {
                InputStream in = getAssets().open(ruta);
                return new WebResourceResponse(tipo(ruta), "utf-8", 200, "OK", cab, in);
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", cab,
                        new ByteArrayInputStream(new byte[0]));
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, u));
            } catch (Exception ignorada) {
                // sin app para abrir el enlace
            }
            return true;
        }
    }

    private static String tipo(String ruta) {
        if (ruta.endsWith(".html")) return "text/html";
        if (ruta.endsWith(".js")) return "text/javascript";
        if (ruta.endsWith(".css")) return "text/css";
        if (ruta.endsWith(".json")) return "application/json";
        if (ruta.endsWith(".svg")) return "image/svg+xml";
        if (ruta.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }
}
