// Workspace transactions clone the page index, never the entire conversation.
// Working copies share immutable pages until a message in that page changes.
// The wire and legacy database representation remains a flat JSON array.
use super::*;
use std::ops::{Index, IndexMut};

const PAGE: usize = 64;

// The desktop keeps one continuous transcript across engine switches. External
// readers need the narrower, current session even after a disconnect/re-pair.
// Store only the boundary and late replies, never a second copy of the text.
#[derive(Clone, Serialize, Deserialize)]
pub struct SessionWindow {
    start: usize,
    #[serde(default, skip_serializing_if = "std::collections::BTreeSet::is_empty")]
    earlier: std::collections::BTreeSet<usize>,
}
impl SessionWindow {
    pub fn new(start: usize) -> Self {
        Self { start, earlier: Default::default() }
    }
}

impl Member {
    pub fn session_messages(&self) -> impl DoubleEndedIterator<Item = &Message> {
        let window = self.session_window.as_ref();
        self.messages.iter().enumerate().skip(window.map_or(0, |w| w.start))
            .filter(move |(i, m)| Self::in_chat(m)
                && window.is_none_or(|w| !w.earlier.contains(i))
                && m.content.iter().all(|p| p.session.is_empty() || p.session == self.session))
            .map(|(_, m)| m)
    }
}

pub fn track_sessions(before: &Workspace, after: &mut Workspace) {
    for (id, a) in &mut after.members {
        let Some(old) = before.members.get(id) else { continue };
        if a.messages.len() <= old.messages.len() {
            continue;
        }
        // A completed input has already been removed from the new queue.
        let running: &Member = if old.sending() { old } else { a };
        if running.running_engine().1 == a.session {
            continue;
        }
        let window = a.session_window.get_or_insert_with(|| SessionWindow::new(0));
        window.earlier.extend((old.messages.len()..a.messages.len())
            .filter(|i| a.messages[*i].role == "assistant"));
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(from = "Vec<Message>")]
pub struct History(Vec<Arc<Vec<Message>>>);

impl From<Vec<Message>> for History {
    fn from(messages: Vec<Message>) -> Self {
        let mut history = Self::default();
        for m in messages {
            history.push(m);
        }
        history
    }
}
impl Serialize for History {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(self.iter())
    }
}
impl Index<usize> for History {
    type Output = Message;
    fn index(&self, i: usize) -> &Message {
        &self.0[i / PAGE][i % PAGE]
    }
}
impl IndexMut<usize> for History {
    fn index_mut(&mut self, i: usize) -> &mut Message {
        &mut Arc::make_mut(&mut self.0[i / PAGE])[i % PAGE]
    }
}

impl History {
    pub fn len(&self) -> usize {
        self.0
            .last()
            .map_or(0, |last| (self.0.len() - 1) * PAGE + last.len())
    }
    pub fn get(&self, i: usize) -> Option<&Message> {
        self.0.get(i / PAGE)?.get(i % PAGE)
    }
    pub fn push(&mut self, message: Message) {
        if self.0.last().is_none_or(|p| p.len() == PAGE) {
            self.0.push(Arc::new(Vec::new()));
        }
        Arc::make_mut(self.0.last_mut().unwrap()).push(message);
    }
    pub fn iter(&self) -> impl DoubleEndedIterator<Item = &Message> + ExactSizeIterator {
        (0..self.len()).map(|i| &self[i])
    }
    pub fn last_mut(&mut self) -> Option<&mut Message> {
        Arc::make_mut(self.0.last_mut()?).last_mut()
    }
    pub fn by_id_mut(&mut self, id: &str) -> Option<&mut Message> {
        let i = self.iter().position(|m| m.id == id)?;
        Some(&mut self[i])
    }
    pub fn matching_mut(
        &mut self,
        matches: impl Fn(&Message) -> bool + Copy,
    ) -> impl Iterator<Item = &mut Message> {
        self.0
            .iter_mut()
            .filter(move |page| page.iter().any(matches))
            .flat_map(move |page| Arc::make_mut(page).iter_mut().filter(move |m| matches(m)))
    }

    // Consumers compare only these candidates. Truncation is handled separately
    // because deleted rows are not part of the new history.
    pub fn candidates<'a>(
        &'a self,
        old: Option<&'a History>,
    ) -> impl Iterator<Item = (usize, &'a Message)> {
        self.0
            .iter()
            .enumerate()
            .filter(move |(i, page)| {
                old.and_then(|h| h.0.get(*i))
                    .is_none_or(|before| !Arc::ptr_eq(before, page))
            })
            .flat_map(|(i, page)| page.iter().enumerate().map(move |(j, m)| (i * PAGE + j, m)))
    }
}

#[cfg(test)]
impl History {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn last(&self) -> Option<&Message> {
        self.0.last()?.last()
    }
    pub fn clear(&mut self) {
        self.0.clear();
    }
    pub fn extend(&mut self, other: Self) {
        for m in other.iter() {
            self.push(m.clone());
        }
    }
}
