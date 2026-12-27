// A tiny notes API. BUGS=1 plants one mistake: anyone signed in can delete any note.
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
)

type user struct {
	ID    int    `json:"id"`
	Email string `json:"email"`
	admin bool
}
type note struct {
	ID    int    `json:"id"`
	Owner int    `json:"owner"`
	Text  string `json:"text"`
}

var (
	mu     sync.Mutex
	next   = 1
	tokens = map[string]*user{}
	notes  = map[string]*note{}
	bugs   = os.Getenv("BUGS") == "1"
)

func send(w http.ResponseWriter, status int, v any) {
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func signedIn(h func(http.ResponseWriter, *http.Request, *user)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		u := tokens[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")]
		if u == nil {
			send(w, 401, nil)
			return
		}
		h(w, r, u)
	}
}

func main() {
	http.HandleFunc("POST /signup", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		u := &user{ID: next}
		json.NewDecoder(r.Body).Decode(u)
		u.ID, u.admin = next, strings.HasPrefix(u.Email, "admin")
		next++
		token := fmt.Sprintf("t%d", u.ID)
		tokens[token] = u
		send(w, 201, map[string]any{"token": token, "id": u.ID})
	})
	http.HandleFunc("GET /me", signedIn(func(w http.ResponseWriter, r *http.Request, u *user) { send(w, 200, u) }))
	http.HandleFunc("GET /notes", signedIn(func(w http.ResponseWriter, r *http.Request, u *user) {
		mine := []*note{}
		for _, n := range notes {
			if n.Owner == u.ID {
				mine = append(mine, n)
			}
		}
		send(w, 200, mine)
	}))
	http.HandleFunc("POST /notes", signedIn(func(w http.ResponseWriter, r *http.Request, u *user) {
		n := &note{}
		json.NewDecoder(r.Body).Decode(n)
		n.ID, n.Owner = next, u.ID
		next++
		notes[fmt.Sprint(n.ID)] = n
		send(w, 201, n)
	}))
	http.HandleFunc("GET /notes/{id}", signedIn(func(w http.ResponseWriter, r *http.Request, u *user) {
		n := notes[r.PathValue("id")]
		if n == nil || (n.Owner != u.ID && !u.admin) {
			send(w, 404, nil)
			return
		}
		send(w, 200, n)
	}))
	http.HandleFunc("PUT /notes/{id}", signedIn(func(w http.ResponseWriter, r *http.Request, u *user) {
		n := notes[r.PathValue("id")]
		if n == nil || n.Owner != u.ID {
			send(w, 404, nil)
			return
		}
		in := note{}
		json.NewDecoder(r.Body).Decode(&in)
		n.Text = in.Text
		send(w, 200, n)
	}))
	http.HandleFunc("DELETE /notes/{id}", signedIn(func(w http.ResponseWriter, r *http.Request, u *user) {
		n := notes[r.PathValue("id")]
		if n == nil || (!bugs && n.Owner != u.ID && !u.admin) {
			send(w, 404, nil)
			return
		}
		delete(notes, r.PathValue("id"))
		w.WriteHeader(204)
	}))
	fmt.Println(http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), nil))
}
