// A tiny notes API. BUGS=1 plants one mistake: the list shows everybody's notes.
import com.sun.net.httpserver.*;
import java.net.InetSocketAddress;
import java.util.*;
import java.util.regex.*;
import java.util.stream.*;

public class App {
    record User(int id, String email, boolean admin) {}
    static class Note { int id, owner; String text; String json() { return "{\"id\":" + id + ",\"owner\":" + owner + ",\"text\":\"" + text + "\"}"; } }
    static final boolean BUGS = "1".equals(System.getenv("BUGS"));
    static final Map<String, User> tokens = new HashMap<>();
    static final Map<Integer, Note> notes = new TreeMap<>();
    static int next = 1;

    static String field(String body, String name) {
        Matcher m = Pattern.compile("\"" + name + "\"\\s*:\\s*\"([^\"]*)\"").matcher(body);
        return m.find() ? m.group(1) : "";
    }

    static synchronized void handle(HttpExchange x) throws java.io.IOException {
        String body = new String(x.getRequestBody().readAllBytes()), out = "{}";
        String[] p = x.getRequestURI().getPath().split("/");
        String route = x.getRequestMethod() + " /" + (p.length > 1 ? p[1] : "") + (p.length > 2 ? "/{id}" : "");
        User me = tokens.get(Objects.toString(x.getRequestHeaders().getFirst("Authorization"), "").replace("Bearer ", ""));
        Note n = p.length > 2 ? notes.get(Integer.parseInt(p[2])) : null;
        boolean mine = n != null && me != null && n.owner == me.id();
        int status = 200;
        if (route.equals("POST /signup")) {
            User u = new User(next++, field(body, "email"), field(body, "email").startsWith("admin"));
            String token = UUID.randomUUID().toString();
            tokens.put(token, u);
            status = 201; out = "{\"token\":\"" + token + "\",\"id\":" + u.id() + "}";
        } else if (me == null) status = 401;
        else switch (route) {
            case "GET /me" -> out = "{\"id\":" + me.id() + ",\"email\":\"" + me.email() + "\"}";
            case "GET /notes" -> out = notes.values().stream().filter(a -> BUGS || a.owner == me.id()).map(Note::json).collect(Collectors.joining(",", "[", "]"));
            case "POST /notes" -> { Note a = new Note(); a.id = next++; a.owner = me.id(); a.text = field(body, "text"); notes.put(a.id, a); status = 201; out = a.json(); }
            case "GET /notes/{id}" -> { if (mine || (n != null && me.admin())) out = n.json(); else status = 404; }
            case "PUT /notes/{id}" -> { if (mine) { n.text = field(body, "text"); out = n.json(); } else status = 404; }
            case "DELETE /notes/{id}" -> { if (mine || (n != null && me.admin())) notes.remove(n.id); else status = 404; }
            default -> status = 404;
        }
        byte[] b = out.getBytes();
        x.sendResponseHeaders(status, b.length);
        x.getResponseBody().write(b);
        x.close();
    }

    public static void main(String[] a) throws Exception {
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", Integer.parseInt(System.getenv("PORT"))), 0);
        s.createContext("/", App::handle);
        s.start();
    }
}
