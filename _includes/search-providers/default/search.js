var SOURCES = window.TEXT_VARIABLES.sources;
var PAHTS = window.TEXT_VARIABLES.paths;
window.Lazyload.js([SOURCES.jquery, PAHTS.search_js], function() {
  var search = (window.search || (window.search = {}));
  var searchData = window.TEXT_SEARCH_DATA || {};

  // Full-text index: the page titles come from TEXT_SEARCH_DATA; the text is read
  // from the pages themselves the first time the search panel is opened.
  var BLOCKS = 'h1,h2,h3,h4,p,li,.project-links a,.artist-card';
  var MAX_PER_PAGE = 6, TARGET_KEY = 'search-target';
  var pages = searchData.pages || [], indexPromise = null, lastQuery = '';

  function normalizePath(path) {
    return path.replace(/index\.html$/, '').replace(/\.html$/, '').replace(/\/$/, '') || '/';
  }

  // Role headings and artist cards are made of separate labels, so join those
  // with a separator instead of running them together.
  function blockText(el) {
    var text = el.textContent;
    if (el.matches('.role,.artist-card')) {
      var parts = [], walker = document.createTreeWalker(el, 4 /* SHOW_TEXT */);
      while (walker.nextNode()) {
        var part = walker.currentNode.nodeValue.trim();
        if (part && !walker.currentNode.parentNode.closest('.artist-card__count')) { parts.push(part); }
      }
      text = parts.join(' · ');
    }
    return text.replace(/\s+/g, ' ').trim();
  }

  function getBlocks(root) {
    return Array.prototype.filter.call(root.querySelectorAll(BLOCKS), function(el) {
      if (el.closest('object')) { return false; }
      if (el.matches('.artist-card')) { return true; }
      return !el.closest('.artist-card') && !el.querySelector(BLOCKS);
    });
  }

  function buildIndex() {
    if (!indexPromise) {
      indexPromise = Promise.all(pages.map(function(page) {
        return fetch(page.url, { credentials: 'same-origin' }).then(function(res) {
          if (!res.ok) { throw new Error('HTTP ' + res.status); }
          return res.text();
        }).then(function(html) {
          var root = new DOMParser().parseFromString(html, 'text/html').querySelector('.js-article-content');
          page.blocks = root ? getBlocks(root).map(blockText).filter(Boolean) : [];
        }).catch(function() {
          indexPromise = null; // titles still work; try the text again next time
        });
      }));
    }
    return indexPromise;
  }

  /// search
  function searchByQuery(query) {
    var phrase = query.toLowerCase().replace(/\s+/g, ' ').trim();
    var words = phrase.split(' ');
    if (!phrase) { return []; }
    function matches(text) {
      text = text.toLowerCase();
      return words.every(function(word) { return text.indexOf(word) >= 0; });
    }
    return pages.map(function(page) {
      var exact = [], loose = [];
      (page.blocks || []).forEach(function(text) {
        if (matches(text)) {
          (text.toLowerCase().indexOf(phrase) >= 0 ? exact : loose).push(text);
        }
      });
      return { page: page, titleMatch: matches(page.title), hits: exact.concat(loose), words: words, phrase: phrase };
    }).filter(function(result) {
      return result.titleMatch || result.hits.length;
    });
  }

  // Everything is added as text nodes, never as HTML.
  function highlight($el, text, words) {
    var pattern = words.map(function(word) {
      return word.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
    }).join('|');
    text.split(new RegExp('(' + pattern + ')', 'gi')).forEach(function(part, i) {
      if (part) { $el.append(i % 2 ? $('<mark></mark>').text(part) : document.createTextNode(part)); }
    });
    return $el;
  }

  function snippet(text, result) {
    var at = text.toLowerCase().indexOf(result.phrase);
    if (at < 0) { at = text.toLowerCase().indexOf(result.words[0]); }
    var start = at > 60 ? text.lastIndexOf(' ', at - 40) + 1 : 0;
    var end = text.length <= start + 150 ? text.length : text.lastIndexOf(' ', start + 150);
    if (end <= at) { end = start + 150; }
    return (start ? '… ' : '') + text.slice(start, end) + (end < text.length ? ' …' : '');
  }

  function renderItem(index, page, text, label, words) {
    var $link = highlight($('<a class="button"></a>').attr('href', page.url), label, words);
    $link.on('click', function(e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) { return; }
      e.preventDefault();
      goTo(page, text);
    });
    return $('<li class="search-result__item"></li>').attr('data-index', index).append($link);
  }

  function render(results) {
    var $root = $('<ul></ul>'), itemIndex = 0;
    if (!results.length) {
      return $('<p class="search-result__empty"></p>').text('No matches');
    }
    results.forEach(function(result) {
      var page = result.page, more = result.hits.length - MAX_PER_PAGE;
      $root.append($('<p class="search-result__header"></p>').text(page.title));
      if (result.titleMatch) {
        $root.append(renderItem(itemIndex++, page, '', 'Go to ' + page.title, result.words));
      }
      result.hits.slice(0, MAX_PER_PAGE).forEach(function(text) {
        $root.append(renderItem(itemIndex++, page, text, snippet(text, result), result.words));
      });
      if (more > 0) { $root.append($('<p class="search-result__more"></p>').text('+ ' + more + ' more')); }
    });
    return $root;
  }

  /// jump to a result
  function findSection(page) {
    return Array.prototype.filter.call(document.querySelectorAll('[data-continuous-url]'), function(el) {
      return normalizePath(el.getAttribute('data-continuous-url')) === normalizePath(page.url);
    })[0];
  }

  function scrollToText(root, text) {
    var target = text && getBlocks(root).filter(function(el) { return blockText(el) === text; })[0];
    var el = target || root, header = document.querySelector('.page__header');
    var offset = (header ? header.getBoundingClientRect().height : 0) + (target ? 80 : 8);
    window.scrollTo(0, Math.max(0, window.pageYOffset + el.getBoundingClientRect().top - offset));
    return target;
  }

  function flash(el) {
    if (!el) { return; }
    el.classList.add('search-hit');
    setTimeout(function() { el.classList.remove('search-hit'); }, 2500);
  }

  function goTo(page, text) {
    // Pages already pulled in by the continuous scroll need no reload.
    var section = findSection(page);
    if (section) {
      search.searchModal.hide();
      flash(scrollToText(section, text));
      return;
    }
    try {
      sessionStorage.setItem(TARGET_KEY, JSON.stringify({ url: page.url, text: text }));
    } catch (err) { /* storage blocked: just open the page */ }
    window.location.href = page.url;
  }

  // Arriving from a result on another page.
  (function() {
    var target = null;
    try {
      target = JSON.parse(sessionStorage.getItem(TARGET_KEY));
      sessionStorage.removeItem(TARGET_KEY);
    } catch (err) { return; }
    if (!target || !target.text || normalizePath(target.url) !== normalizePath(window.location.pathname)) { return; }
    var section = findSection(target) || document.querySelector('.js-article-content');
    if (!section) { return; }

    // Images and neighbouring pages still loading move things around, so settle
    // on the match a few times, unless the reader has started scrolling.
    var moved = false, events = ['wheel', 'touchstart', 'keydown', 'mousedown'];
    function onMove() { moved = true; }
    events.forEach(function(name) { window.addEventListener(name, onMove, { passive: true }); });
    function settle() { return moved ? null : scrollToText(section, target.text); }
    flash(settle());
    [300, 800, 1600].forEach(function(delay) { setTimeout(settle, delay); });
    if (document.readyState !== 'complete') { window.addEventListener('load', settle); }
    setTimeout(function() {
      events.forEach(function(name) { window.removeEventListener(name, onMove); });
    }, 3000);
  })();

  // search box
  var $result = $('.js-search-result'), $resultItems;
  var lastActiveIndex, activeIndex;

  function clear() {
    lastQuery = '';
    $result.html(null);
    $resultItems = $('.search-result__item'); activeIndex = 0;
  }
  function onInputNotEmpty(val) {
    lastQuery = val;
    $result.empty().append(render(searchByQuery(val)));
    $resultItems = $('.search-result__item'); activeIndex = 0;
    $resultItems.eq(0).addClass('active');
  }

  search.clear = clear;
  search.onInputNotEmpty = onInputNotEmpty;
  search.onShow = function() {
    buildIndex().then(function() { lastQuery && onInputNotEmpty(lastQuery); });
  };

  function updateResultItems() {
    lastActiveIndex >= 0 && $resultItems.eq(lastActiveIndex).removeClass('active');
    activeIndex >= 0 && $resultItems.eq(activeIndex).addClass('active');
  }

  function moveActiveIndex(direction) {
    var itemsCount = $resultItems ? $resultItems.length : 0;
    if (itemsCount > 1) {
      lastActiveIndex = activeIndex;
      if (direction === 'up') {
        activeIndex = (activeIndex - 1 + itemsCount) % itemsCount;
      } else if (direction === 'down') {
        activeIndex = (activeIndex + 1 + itemsCount) % itemsCount;
      }
      updateResultItems();
    }
  }

  // Char Code: 13  Enter, 37  ⬅, 38  ⬆, 39  ➡, 40  ⬇
  $(window).on('keyup', function(e) {
    var modalVisible = search.getModalVisible && search.getModalVisible();
    if (modalVisible) {
      if (e.which === 38) {
        modalVisible && moveActiveIndex('up');
      } else if (e.which === 40) {
        modalVisible && moveActiveIndex('down');
      } else if (e.which === 13) {
        modalVisible && $resultItems && $resultItems.length && activeIndex >= 0 && $resultItems.eq(activeIndex).children('a')[0].click();
      }
    }
  });

  $result.on('mouseover', '.search-result__item > a', function() {
    var itemIndex = $(this).parent().data('index');
    itemIndex >= 0 && (lastActiveIndex = activeIndex, activeIndex = itemIndex, updateResultItems());
  });
});
